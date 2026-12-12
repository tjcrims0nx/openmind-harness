'use strict';
const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { deflateSync } = require('node:zlib');

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(entries) {
  const files = [], directory = [];
  let offset = 0;
  for (const [name, contents] of entries) {
    const filename = Buffer.from(name), bytes = Buffer.from(contents), crc = crc32(bytes);
    const entry = Buffer.alloc(30);
    entry.writeUInt32LE(0x04034b50, 0); entry.writeUInt16LE(20, 4);
    entry.writeUInt32LE(crc, 14); entry.writeUInt32LE(bytes.length, 18);
    entry.writeUInt32LE(bytes.length, 22); entry.writeUInt16LE(filename.length, 26);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50, 0); index.writeUInt16LE(20, 4); index.writeUInt16LE(20, 6);
    index.writeUInt32LE(crc, 16); index.writeUInt32LE(bytes.length, 20);
    index.writeUInt32LE(bytes.length, 24); index.writeUInt16LE(filename.length, 28);
    index.writeUInt32LE(offset, 42);
    files.push(entry, filename, bytes); directory.push(index, filename);
    offset += entry.length + filename.length + bytes.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

function makePdf(digits) {
  assert.match(digits, /^\d{7}$/);
  const stream = 'BT /F1 58 Tf 40 85 Td (' + digits + ') Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + 'endstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(pdf);
    pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(pdf);
}

async function makeImage(page, digits) {
  // Raster only: the answer is not in the filename, alt text, or PNG metadata.
  const png = await page.evaluate(value => {
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 200;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff'; context.fillRect(0, 0, 640, 200);
    context.fillStyle = '#000'; context.font = 'bold 94px monospace';
    context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText(value, 320, 100);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const gray = [];
    for (let i = 0; i < rgba.length; i += 4) gray.push(rgba[i]);
    return gray;
  }, digits);
  // Encode only pixels, without any textual or browser metadata chunks.
  const chunk = (type, bytes) => {
    const name = Buffer.from(type), data = Buffer.concat([name, bytes]);
    const size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(bytes.length); crc.writeUInt32BE(crc32(data));
    return Buffer.concat([size, data, crc]);
  };
  const width = 640, height = 200, header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8;
  const raw = Buffer.alloc((width + 1) * height), pixels = Buffer.from(png);
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (width + 1) + 1, y * width, (y + 1) * width);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function exerciseLiveAttachmentFormats(page, provider, mark) {
  const used = new Set();
  function nextCode() {
    do {
      const code = String(randomInt(1000000, 10000000));
      if (!used.has(code)) { used.add(code); return code; }
    } while (true);
  }
  const results = {};
  for (const spec of [
    {id:'zip-entry', action:'Files', name:'archive.zip', type:'application/zip', selected:'selected.txt', wire:'text/plain'},
    {id:'pdf', action:'Files', name:'sample.pdf', type:'application/pdf', wire:'application/pdf'},
    {id:'png', action:'Photos', name:'sample.png', type:'image/png', wire:'image/png'}
  ]) {
    mark('live-attachment-' + spec.id + '-selection');
    await page.getByRole('button', {name:'+ New', exact:true}).click();
    await page.locator('#chat-provider').selectOption(provider);
    const code = nextCode(), decoy = nextCode();
    const data = spec.selected ? storedZip([['selected.txt', code], ['not-selected.txt', decoy]])
      : spec.id === 'pdf' ? makePdf(code) : await makeImage(page, code);
    let requests = 0;
    const isChat = request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/chat';
    const count = request => { if (isChat(request)) requests++; };
    page.on('request', count);
    try {
      await page.getByRole('button', {name:'Add photos or files', exact:true}).click();
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('group', {name:'Add attachments', exact:true})
        .getByRole('button', {name:spec.action, exact:true}).click();
      await (await chooser).setFiles({name:spec.name, mimeType:spec.type, buffer:data});
      if (spec.selected) {
        const dialog = page.getByRole('dialog', {name:'Inspect ZIP', exact:true});
        await dialog.getByText('not-selected.txt', {exact:true}).waitFor();
        await dialog.getByRole('checkbox', {name:/^selected\.txt\b/}).check();
        await dialog.getByRole('button', {name:'Attach selected', exact:true}).click();
      }
      const selected = spec.selected ?? spec.name;
      await page.getByRole('button', {name:'Remove ' + selected, exact:true}).waitFor();
      const prompt = 'Read the seven-digit number in ' + selected + '. Reply only with the seven digits, without spaces.';
      await page.locator('#message').fill(prompt);
      assert.equal(requests, 0, 'Attachment selection must not send a chat request');
      mark('live-attachment-' + spec.id + '-submit');
      const requested = page.waitForRequest(isChat, {timeout:15000});
      await page.locator('.composer button[type=submit]').click();
      const request = await requested;
      const messages = request.postDataJSON()?.messages ?? [];
      const raw = messages.at(-1);
      const sent = raw?.attachments?.[0];
      assert.ok(messages.length === 1 && raw?.content === prompt && raw?.attachments?.length === 1,
        'Expected one new message with one explicitly selected attachment');
      assert.ok(sent?.name === selected && sent.type === spec.wire, 'Selected attachment was missing or incorrect');
      const expected = spec.selected ? Buffer.from(code) : data;
      assert.ok(Buffer.from(sent.data, 'base64').equals(expected), 'Sent bytes do not match the selected file');
      assert.ok(!prompt.includes(code) && !selected.includes(code), 'Verification answer leaked into the prompt');
      mark('live-attachment-' + spec.id + '-reply');
      await page.waitForFunction(() => {
        const notice = document.querySelector('.notice')?.textContent ?? '';
        return notice.startsWith('Response from ') ||
          ['Provider response timed out.', 'Provider stream interrupted.', 'Reply ended before completion.'].includes(notice);
      }, null, {timeout:90000});
      assert.ok((await page.locator('.notice').innerText()).startsWith('Response from '), 'Attachment reply did not complete');
      const reply = await page.locator('.message.assistant > .message-body').innerText();
      assert.ok(new RegExp('(^|[^0-9])' + code + '($|[^0-9])').test(reply), 'Provider did not return the number from the file');
      assert.ok(!spec.selected || !reply.includes(decoy), 'Reply contains the unselected ZIP entry number');
      assert.equal(requests, 1, 'Expected exactly one chat request for this attachment');
      results[spec.id] = true;
      console.log('PASS: live provider read selected ' + spec.id + ' through the chat composer.');
    } finally {
      page.off('request', count);
    }
  }
  return results;
}

module.exports = { exerciseLiveAttachmentFormats, storedZip, makePdf, makeImage };
