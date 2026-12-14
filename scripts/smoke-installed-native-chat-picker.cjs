'use strict';
// Test the shipped composer against a real OS dialog, without CDP filechooser
// interception, provider credentials, fixture providers or production hooks.
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { isAbsolute, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { _electron } = require('playwright-core');
const { nativeAction } = require('./native-python-consent.cjs');

async function main() {
  const [appPath, output] = process.argv.slice(2);
  assert.ok(isAbsolute(appPath) && isAbsolute(output));
  assert.match(process.env.GITHUB_SHA || '', /^[a-f0-9]{40}$/);
  assert.match(process.env.OMH_DESKTOP_PACKAGE_SHA256 || '', /^[a-f0-9]{64}$/);
  assert.ok(['linux', 'win32'].includes(process.platform));
  const linux = process.platform === 'linux';
  const root = await mkdtemp(join(tmpdir(), 'omh-picker-'));
  let app;
  let stage = 'setup';
  function mark(next) { stage = next; console.log('OMH_NATIVE_CHAT_PICKER=' + stage); }
  try {
    const config = join(root, 'config'), files = join(root, 'fixtures');
    const fileName = 'proof.txt', selectedPath = join(files, fileName);
    const contents = 'OMH native file picker synthetic fixture\n';
    await mkdir(files);
    await writeFile(selectedPath, contents);
    if (linux) {
      for (const gtk of ['gtk-3.0', 'gtk-4.0']) {
        await mkdir(join(config, gtk), { recursive:true });
        await writeFile(join(config, gtk, 'bookmarks'), pathToFileURL(files).href + ' Fixtures\n');
      }
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(key)));
    Object.assign(env, { XDG_CONFIG_HOME:config, OMH_WORKSPACE:join(root,'workspace'), OMH_STATE_DIR:join(root,'state') });
    const args = ['--disable-gpu', '--lang=en-US', '--user-data-dir='+join(root,'profile')];
    if (linux) args.push('--password-store=gnome-libsecret');
    mark('launch');
    app = await _electron.launch({ executablePath:appPath, args, env, timeout:45000 });
    const page = await app.firstWindow({ timeout:45000 });
    const draft = 'Unsent native picker draft.';
    const composer = page.locator('#message');
    await composer.waitFor();
    await composer.fill(draft);
    let requests = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/chat') requests++;
    });
    const input = page.locator('input[type=file][aria-label="Choose files"]');
    await input.evaluate(element => {
      window.__omhNativePickerEvents = [];
      for (const type of ['cancel', 'change']) {
        element.addEventListener(type, async event => {
          const [file] = element.files;
          window.__omhNativePickerEvents.push({ type, trusted:event.isTrusted, count:element.files.length,
            name:file?.name, text:file ? await file.text() : undefined });
        }, {capture:true});
      }
    });
    const openFiles = async () => {
      await page.getByRole('button', {name:'Add photos or files', exact:true}).click();
      await page.getByRole('group', {name:'Add attachments', exact:true}).getByRole('button', {name:'Files', exact:true}).click();
    };
    const title = linux ? 'Open Files' : 'Open';
    const remove = page.getByRole('button', {name:'Remove ' + fileName, exact:true});
    mark('native-cancel');
    await openFiles();
    await nativeAction(app, title, 'Cancel');
    await page.waitForFunction(() => window.__omhNativePickerEvents.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__omhNativePickerEvents), [{type:'cancel',trusted:true,count:0,name:undefined,text:undefined}]);
    assert.equal(await remove.count(), 0);
    assert.equal(await composer.inputValue(), draft);
    mark('native-select');
    await openFiles();
    await nativeAction(app, title, 'Open', selectedPath);
    await remove.waitFor();
    await page.waitForFunction(() => window.__omhNativePickerEvents.length === 2);
    assert.deepEqual(await page.evaluate(() => window.__omhNativePickerEvents.at(-1)), {type:'change',trusted:true,count:1,name:fileName,text:contents});
    assert.equal(await composer.inputValue(), draft);
    mark('remove-without-send');
    await remove.click();
    await remove.waitFor({state:'detached'});
    assert.equal(await composer.inputValue(), draft);
    assert.equal(requests, 0, 'Selecting or removing a file must not send chat');
    await mkdir(output, { recursive:true });
    await writeFile(join(output,'native-chat-picker.json'),JSON.stringify({platform:process.platform,
      commitSha:process.env.GITHUB_SHA,packageSha256:process.env.OMH_DESKTOP_PACKAGE_SHA256,
      nativeCancel:true,nativeSelection:true,selectedBytesMatched:true,draftPreserved:true,chatRequests:requests})+'\n');
    console.log('PASS: installed native chat picker canceled and selected the exact file without sending chat');
  } catch (error) {
    // Never report raw native helper stderr, paths, captured images, or files.
    console.error('Installed native chat picker failed:',stage,error.name);
    process.exitCode = 1;
  } finally {
    try { await app?.close(); } finally { await rm(root,{recursive:true,force:true}); }
  }
}
main().catch(() => { console.error('Installed native chat picker setup or cleanup failed'); process.exitCode=1; });
