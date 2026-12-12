'use strict';
// Separate installed test: never replaces the Electron dialog or supplies the
// selected path through Chromium, app IPC, or a production test hook.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, mkdir, writeFile, readFile, rm } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { basename, join, isAbsolute } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const { _electron } = require('playwright-core');
const execute = promisify(execFile);
const isLinux = process.platform === 'linux';
const model = 'omh-picker-consent-fixture';
const filename = isLinux ? 'attachment.csv' : 'omh native picker.csv';
const question = 'Summarize the attached acceptance document.';
const followup = 'Continue without any document data.';

let stage = 'setup';
function mark(name) {
  stage = name;
  console.log('OMH_NATIVE_FILE_ACCEPTANCE_STAGE=' + name);
}
async function xdotool(args) {
  return (await execute('xdotool', args, { timeout: 4000 })).stdout.trim();
}
async function findXWindow(pid, title) {
  const deadline = Date.now() + 15000;
  const exact = '^' + title.replace(/[.*+?^$\\{}()|[\]]/g, '\\$&') + '$';
  while (Date.now() < deadline) {
    const result = await xdotool(['search', '--all', '--onlyvisible', '--pid', String(pid), '--name', exact])
      .catch(error => { if (error.code !== 1) throw error; return ''; });
    const ids = [...new Set(result.split(/\s+/).filter(Boolean))];
    assert.ok(ids.length < 2, 'Multiple matching X11 file dialog windows');
    if (ids.length === 1) return ids[0];
    await delay(100);
  }
  throw Error('Native X11 file picker did not appear');
}
// Observe only the verified native dialog on the isolated CI display. OCR
// output and captured pixels stay in memory and never reach logs/artifacts.
async function nativeVision(stage, command, args, options, input) {
  const run = execute(command, args, { timeout: 5000, ...options });
  if (input !== undefined) {
    run.child.stdin.on('error', () => {});
    run.child.stdin.end(input);
  }
  try {
    return (await run).stdout;
  } catch (error) {
    // Report only the failing component and disposition, never pixels, OCR
    // text, raw stderr, or an OS file path.
    const result = error.killed ? 'timeout' : 'failed';
    console.log('OMH_X11_VISION=' + JSON.stringify({ stage, result }));
    throw error;
  }
}
async function findNativeLabel(window, label, checkFocus) {
  const expected = label.split(' ');
  const deadline = Date.now() + 12000;
  const xid = '0x' + Number(window).toString(16);
  do {
    await checkFocus();
    // xwd captures the exact X11 window without ImageMagick's interactive
    // import path. Convert the dump offline; PGM avoids PNG compression.
    const image = await nativeVision('capture', 'xwd', ['-silent', '-id', xid],
      { encoding: 'buffer', maxBuffer: 12 * 1024 * 1024 });
    const pixels = await nativeVision('scale', 'convert',
      ['-limit', 'thread', '1', 'xwd:-', '-resize', '200%', '-colorspace', 'Gray', '-depth', '8', 'pgm:-'],
      { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }, image);
    const tsv = await nativeVision('ocr', 'tesseract',
      ['stdin', 'stdout', '-l', 'eng', '--psm', '11', 'tsv'],
      { maxBuffer: 128 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: '1' } }, pixels);
    const lines = new Map();
    for (const row of tsv.split('\n')) {
      const [level, page, block, paragraph, line, , x, y, width, height, confidence, word] = row.split('\t');
      const box = [x, y, width, height].map(Number);
      if (level !== '5' || !word || Number(confidence) < 30 ||
          !box.every(Number.isSafeInteger) || box.some(n => n < 0) || !box[2] || !box[3]) continue;
      const key = [page, block, paragraph, line].join(':');
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key).push({ word, box });
    }
    const matches = [];
    for (const line of lines.values()) {
      for (let i = 0; i <= line.length - expected.length; i++) {
        const words = line.slice(i, i + expected.length);
        if (words.every((w, k) => w.word === expected[k])) matches.push(words[0].box);
      }
    }
    assert.ok(matches.length <= 1, 'Native action label is ambiguous');
    if (matches.length === 1) {
      const [x, y, width, height] = matches[0];
      return [String(Math.floor((x + width / 2) / 2)), String(Math.floor((y + height / 2) / 2))];
    }
    await delay(150);
  } while (Date.now() < deadline);
  throw new Error('Expected action label did not appear in the native dialog');
}
async function linuxNativeAction(pid, title, button, selectedPath) {
  const picker = title === 'Attach files';
  const confirm = ({ 'Save to File Library?': 'Save locally', 'Share document text?': 'Share and send', 'Run Python locally?': 'Run Python' })[title];
  assert.ok(picker || confirm, 'Unexpected native dialog');
  if (selectedPath !== undefined) {
    assert.ok(picker && button === 'Open' && isAbsolute(selectedPath), 'Invalid picker action');
  } else {
    assert.ok(button === 'Cancel' || (!picker && button === confirm), 'Unexpected native button');
  }
  const window = await findXWindow(pid, title);
  const properties = (await execute('xprop', ['-id', window, 'WM_TRANSIENT_FOR', '_NET_WM_WINDOW_TYPE'],
    { timeout: 4000 })).stdout;
  const parent = properties.match(/^WM_TRANSIENT_FOR\(WINDOW\): window id # (0x[1-9a-f][0-9a-f]*)/mi)?.[1];
  const typedDialog = /^_NET_WM_WINDOW_TYPE\([^)]*\) = [^\n]*_NET_WM_WINDOW_TYPE_DIALOG/m.test(properties);
  const ownerProperties = parent ? (await execute('xprop', ['-id', parent, '_NET_WM_PID'],
    { timeout: 4000 })).stdout : '';
  const owned = Number(ownerProperties.match(/^_NET_WM_PID\(CARDINAL\) = (\d+)$/m)?.[1]) === pid;
  const diagnostic = { typedDialog, transient: Boolean(parent), owned, focused: false };
  try {
    assert.ok(typedDialog && owned, 'Native dialog must be transient for the installed app');
    await xdotool(['windowfocus', '--sync', window]);
    const assertFocus = async () => {
      diagnostic.focused = (await xdotool(['getwindowfocus'])) === window;
      assert.ok(diagnostic.focused, 'Native dialog did not retain X11 focus');
    };
    const key = async (...keys) => {
      await assertFocus();
      await xdotool(['key', '--clearmodifiers', ...keys]);
    };

    const clickLabel = async (label) => {
      const point = await findNativeLabel(window, label, assertFocus);
      await assertFocus();
      await xdotool(['mousemove', '--window', window, ...point, 'click',
        '1']);
    };
    // Clicking the actual bookmark and then the real file row avoids GTK's
    // ambiguous location-entry submission in Chromium's multi-file chooser.
    if (selectedPath !== undefined) {
      await clickLabel('Fixtures');
      diagnostic.bookmarkActivated = true;
      await clickLabel(basename(selectedPath));
      diagnostic.fileRowClicked = true;
      await clickLabel('Open');
      diagnostic.openButtonClicked = true;
    } else if (button === 'Cancel') {
      await key('Escape');
    } else {
      await clickLabel(button);
    }
  } finally {
    console.log('OMH_X11_PICKER=' + JSON.stringify(diagnostic));
  }
}
async function nativeAction(app, title, button, selectedPath) {
  // Playwright's OS spawn process can be a Windows cmd.exe wrapper.
  // The Electron main process is the owner we need, not its launcher.
  const pid = await app.evaluate(() => process.pid);
  assert.ok(Number.isInteger(pid) && pid > 0);
  console.log('OMH_NATIVE_OWNER=' + JSON.stringify({launcherMatchesMain:app.process().pid===pid}));
  if (!isLinux) {
    await execute('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', join(__dirname, 'native-file-picker-windows.ps1'),
      '-AppPid', String(pid), '-Title', title, '-Button', button,
      ...(selectedPath ? ['-Selection', selectedPath] : [])
    ], { timeout: 38000, windowsHide: true }).catch(error=>{
      for(const raw of String(error.stderr||'').split(/\r?\n/)){
        const line=raw.trim();
        if(/^OMH_WINDOWS_NATIVE_PICKER=native-(?:helper-setup|find-owned-dialog|close-file-picker|fill-filename|press-button)$/.test(line))console.log(line);
        if(/^OMH_WINDOWS_NATIVE_PICKER_COUNTS=visible:\d{1,5},exactVisible:\d{1,5},exactHidden:\d{1,5},exactPid:\d{1,5},exactOwner:\d{1,5},exactForeign:\d{1,5},targetWindows:\d{1,5},targetVisible:\d{1,5},ownedDialog:\d{1,5},ownedChrome:\d{1,5},ownedShell:\d{1,5},ownedOther:\d{1,5},foreignDialog:\d{1,5}$/.test(line))console.log(line);
      }
      throw error;
    });
    return;
  }
  await linuxNativeAction(pid, title, button, selectedPath);
}
async function liveLoopback(marker) {
  const observations = [];
  let count = 0;
  let invalid = false;
  const server = createServer(async (request, response) => {
    try {
      count++;
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') throw Error('route');
      let bytes = 0;
      const chunks = [];
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 100_000) throw Error('request-size');
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.model !== model || body.stream !== true || !Array.isArray(body.messages)) throw Error('format');
      // Store only booleans. Do not emit request bodies, document text or headers.
      const content = body.messages.map(message => String(message.content ?? '')).join('\n');
      observations.push({
        marker: content.includes(marker),
        question: content.includes(question),
        followup: content.includes(followup)
      });
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Consent fixture success.' + (content.includes(marker) ? ' Quoted: ' + marker : '') } }] }) + '\n\ndata: [DONE]\n\n');
    } catch {
      invalid = true;
      response.destroy();
    }
  });
  server.listen(11434, '127.0.0.1');
  await once(server, 'listening');
  return {
    observations,
    get count() { return count; },
    get invalid() { return invalid; },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
  };
}
async function main() {
  assert.ok(['linux', 'win32'].includes(process.platform));
  assert.ok(process.env.OMH_TEST_APP && isAbsolute(process.env.OMH_TEST_APP));
  assert.ok(process.env.OMH_TEST_OUTPUT && isAbsolute(process.env.OMH_TEST_OUTPUT));
  assert.match(process.env.OMH_TEST_COMMIT || '', /^[a-f0-9]{40}$/);
  assert.match(process.env.OMH_TEST_PACKAGE_SHA256 || '', /^[a-f0-9]{64}$/);
  const output = process.env.OMH_TEST_OUTPUT;
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), 'omh-native-file-ui-'));
  const fixtureFolder = isLinux ? join(root, 'fixtures') : root;
  const documentPath = join(fixtureFolder, filename);
  const marker = 'native-picker-evidence-' + randomUUID();
  const profile = join(root, 'profile');
  const vaultName = join(profile, 'file-library.v1');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(name)));
  Object.assign(env, {
    XDG_CONFIG_HOME: join(root, 'config'),
    OMH_WORKSPACE: join(root, 'workspace'),
    OMH_STATE_DIR: join(root, 'state'),
    OMH_OLLAMA_MODEL: model
  }, isLinux ? { GTK_USE_PORTAL: '0' } : {});
  let app, upstream;
  const evidence = {
    platform: process.platform,
    sourceCommit: process.env.OMH_TEST_COMMIT,
    installerSha256: process.env.OMH_TEST_PACKAGE_SHA256,
    completed: false
  };
  async function launch() {
    app = await _electron.launch({
      executablePath: process.env.OMH_TEST_APP,
      args: ['--disable-gpu', '--user-data-dir=' + profile,
        ...(isLinux ? ['--xdg-portal-required-version=9999', '--password-store=gnome-libsecret'] : [])],
      env,
      timeout: 45000
    });
    const page = await app.firstWindow({ timeout: 45000 });
    await page.getByRole('button', { name: 'Attach files', exact: true }).waitFor({ timeout: 45000 });
    return page;
  }
  async function settings(page) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const library = page.getByRole('region', { name: 'File Library' });
    await library.waitFor();
    return library;
  }
  async function closeApp() {
    if (!app) return;
    const current = app;
    app = null;
    await current.close();
  }
  try {
    await mkdir(env.XDG_CONFIG_HOME, { recursive: true });
    if (isLinux) {
      await mkdir(fixtureFolder);
      // Seed only a standard GTK folder bookmark in the disposable CI
      // profile. The native chooser still resolves the actual file selection.
      for (const version of ['gtk-3.0', 'gtk-4.0']) {
        const config = join(env.XDG_CONFIG_HOME, version);
        await mkdir(config);
        await writeFile(join(config, 'bookmarks'), pathToFileURL(fixtureFolder).href + ' Fixtures\n',
          { flag: 'wx', mode: 0o600 });
      }
    }
    await writeFile(documentPath, 'record,content\nselection,' + marker + '\n', { flag: 'wx' });
    upstream = await liveLoopback(marker);
    mark('launch-installed-app');
    let page = await launch();
    const attach = page.getByRole('button', { name: 'Attach files', exact: true });
    mark('cancel-real-os-picker');
    await attach.click();
    await nativeAction(app, 'Attach files', 'Cancel');
    await page.waitForFunction(() => document.querySelector('.attach-trigger')?.disabled === false);
    assert.equal(await page.getByRole('list', { name: 'Attached local files' }).count(), 0);
    evidence.osPickerCancel = true;

    mark('select-real-file-through-os-picker');
    await attach.click();
    await nativeAction(app, 'Attach files', 'Open', documentPath);
    mark('wait-for-selected-file-in-composer');
    const chips = page.getByRole('list', { name: 'Attached local files' });
    await chips.getByText(filename, { exact: true }).waitFor({ timeout: 15000 }).catch(async error=>{
      const state=await page.evaluate(()=>{
        const button=document.querySelector('.attach-trigger');
        const alert=document.querySelector('.composer-attachments [role=alert]');
        return {pickerPending:button?.disabled===true,chooserAlert:!!alert,
          chips:document.querySelectorAll('[aria-label="Attached local files"] li').length};
      }).catch(()=>null);
      if(state)console.log('OMH_NATIVE_PICKER_STATE='+JSON.stringify(state));
      throw error;
    });
    evidence.osPickerFileSelected = true;
    assert.equal(upstream.count, 0);
    await assert.rejects(readFile(vaultName), { code: 'ENOENT' });

    mark('save-and-check-encrypted-file');
    await chips.getByRole('button', { name: 'Save ' + filename + ' locally', exact: true }).click();
    await nativeAction(app, 'Save to File Library?', 'Save locally');
    await page.getByText('Extracted text saved in Settings → File Library.', { exact: true }).waitFor({ timeout: 20000 });
    const ciphertext = await readFile(vaultName);
    assert.ok(ciphertext.length > 32);
    assert.equal(ciphertext.includes(Buffer.from(marker)), false);
    assert.equal(ciphertext.includes(Buffer.from(filename)), false);
    assert.equal(upstream.count, 0);
    evidence.encryptedStorage = true;
    await closeApp();

    mark('preview-after-cold-restart');
    page = await launch();
    await page.waitForFunction(() => Array.from(document.querySelectorAll('#chat-provider option'))
      .some(option => option.value === 'ollama' && !option.disabled), null, { timeout: 30000 });
    await page.locator('#chat-provider').selectOption('ollama');
    const library = await settings(page);
    mark('searches-decrypted-library-locally');
    await library.getByRole('searchbox', { name: 'Search saved files' }).fill(marker);
    await library.getByRole('button', { name: 'Search', exact: true }).click();
    await library.getByText('1 matching files', { exact: true }).waitFor();
    assert.equal(upstream.count, 0);
    evidence.localDocumentSearch = true;
    await library.getByText(filename, { exact: true }).waitFor();
    await library.getByRole('button', { name: 'Preview', exact: true }).click();
    const extracted = library.getByRole('region', { name: 'Extracted text' }).locator('pre');
    await extracted.waitFor();
    assert.ok((await extracted.textContent()).includes(marker));
    evidence.libraryReopened = true;
    assert.equal(upstream.count, 0);

    mark('intentional-share-cancel-makes-no-provider-request');
    await library.getByRole('button', { name: 'Attach ' + filename + ' to chat', exact: true }).click();
    const composer = page.locator('.composer');
    await composer.waitFor();
    await composer.getByRole('list', { name: 'Library documents for this message' })
      .getByText(filename, { exact: true }).waitFor();
    const message = composer.locator('#message');
    const send = composer.locator('button[type=submit]');
    await message.fill(question);
    await send.click();
    await nativeAction(app, 'Share document text?', 'Cancel');
    await page.waitForFunction(() => document.querySelector('.notice')?.textContent?.startsWith('Not sent.'));
    assert.equal(await message.inputValue(), question);
    assert.equal(upstream.count, 0);
    evidence.shareCancelNoUpstream = true;

    mark('explicitly-approve-once-and-verify-upstream');
    await send.click();
    await nativeAction(app, 'Share document text?', 'Share and send');
    await page.waitForFunction(() => document.querySelector('.notice')?.textContent?.startsWith('Response from '), null,
      { timeout: 20000 });
    assert.ok(!upstream.invalid);
    assert.equal(upstream.count, 1);
    assert.deepEqual(upstream.observations, [{ marker: true, question: true, followup: false }]);
    evidence.approvedIncludesDocument = true;

    mark('approved-source-opens-local-document');
    const citations = page.getByRole('button', { name: 'Document 1', exact: true });
    assert.equal(await citations.count(), 1);
    await citations.click();
    const sourcePreview = page.getByRole('region', { name: 'Extracted text' }).locator('pre');
    await sourcePreview.waitFor();
    assert.ok((await sourcePreview.textContent()).includes(marker));
    assert.equal(upstream.count, 1);
    evidence.approvedCitationOpensLocalPreview = true;
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    mark('followup-does-not-automatically-resend-document');
    await message.fill(followup);
    await send.click();
    await page.waitForFunction(() => [...document.querySelectorAll('article.assistant')]
      .filter(node => node.textContent.includes('Consent fixture success.')).length === 2, null, { timeout: 20000 });
    assert.ok(!upstream.invalid);
    assert.equal(upstream.count, 2);
    assert.deepEqual(upstream.observations[1], { marker: false, question: false, followup: true });
    const current = await readFile(vaultName);
    assert.deepEqual(current, ciphertext, 'Sending must not rewrite the encrypted extract library');
    evidence.followupDoesNotResendDocument = true;
    evidence.completed = true;
  } finally {
    try { await closeApp(); } finally {
      try { await upstream?.close(); } finally {
        await writeFile(join(output, 'native-file-picker.json'), JSON.stringify({ ...evidence, stage }) + '\n');
        await rm(root, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
}
module.exports={nativeAction};
if (require.main === module) main().catch(error => {
  // Source paths, fixture text, UI dumps and transport bodies aren’t emitted.
  const type = error?.name === 'TimeoutError' ? 'UI timeout' :
    error?.code === 'ERR_ASSERTION' ? 'assertion' :
    Number.isInteger(error?.code) ? 'native helper exit ' + error.code :
    error?.killed ? 'native helper timeout' : 'setup or OS action';
  console.error('Native file picker acceptance failed at stage: ' + stage + ' (' + type + ')');
  process.exitCode = 1;
});
