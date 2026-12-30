'use strict';
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const {basename,join,isAbsolute}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {promisify}=require('node:util');
const execute=promisify(execFile);
const isLinux=process.platform==='linux';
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
  const picker = title === 'Attach files' || title === 'Open Files';
  const confirm = title === 'Run Python locally?' ? 'Run Python' : title === 'Use personal provider' ? 'Use personal key' : undefined;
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
  const picker = ['Attach files','Open Files','Open'].includes(title);
  assert.ok((picker && (button==='Cancel'||button==='Open')) ||
    (title==='Run Python locally?' && ['Cancel','Run Python'].includes(button)) ||
    (title==='Use personal provider' && ['Cancel','Use personal key'].includes(button)),
    'Unexpected test dialog or button');
  assert.ok(selectedPath===undefined || (picker && button==='Open' && isAbsolute(selectedPath)));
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
module.exports={nativeAction};
