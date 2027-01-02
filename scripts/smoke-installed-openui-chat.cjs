'use strict';
// Run the same UI assertions against installed binaries in controlled and live modes.
const assert = require('node:assert/strict');
const { _electron } = require('playwright-core');
const { mkdtemp, mkdir, readFile, writeFile, rename, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, dirname, isAbsolute } = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { verifyProductionArchive } = require('../desktop/production-archive.cjs');
const { stageWindowsRecoveryApp } = require('./checkpoint-overlap-fixture.cjs');
const { exerciseLiveAttachmentFormats } = require('./installed-attachment-formats.cjs');
const { startFixture, model, answerPrompt, cancelPrompt } = require('./installed-chat-fixture.cjs');

let stage = 'environment';
function mark(name) { stage = name; console.log('OMH_ACCEPTANCE_STAGE=' + name); }
class ConfirmedGemini503 extends Error {
  constructor(atStage) { super('Confirmed upstream Gemini 503'); this.atStage = atStage; }
}
async function checkWindowsDuplicate(profile, appPath, env) {
  const file = join(profile, 'Local State');
  const backup = file + '.test-backup';
  const ownerKey = JSON.parse(await readFile(file, 'utf8')).os_crypt?.encrypted_key;
  assert.ok(ownerKey, 'Primary profile has no OS-backed key');
  // In this disposable test profile model the first-launch interval before
  // Chromium has flushed the owner's key. Never log or export the key bytes.
  await rename(file, backup);
  try {
    await promisify(execFile)(appPath, ['--user-data-dir=' + profile, '--disable-gpu'], {env, timeout:20000, windowsHide:true});
    let settings;
    try {
      settings = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const writtenKey = settings && JSON.parse(settings).os_crypt?.encrypted_key;
    assert.ok(!writtenKey || writtenKey === ownerKey, 'Duplicate launch replaced the primary profile encryption key');
  } finally {
    await rename(backup, file);
  }
}

async function main(attempt) {
  mark('environment');
  const mode = process.env.OMH_TEST_CHAT_MODE || 'live';
  assert.ok(['fixture','live'].includes(mode), 'Unknown installed chat test mode');
  const controlled = mode === 'fixture';
  const provider = controlled ? 'ollama' : (process.env.OMH_LIVE_CHAT_PROVIDER || (process.env.OPENAI_API_KEY ? 'openai' : 'gemini'));
  if (!controlled) assert.ok(['openai','gemini'].includes(provider), 'Unsupported live acceptance provider');
  if (controlled) assert.ok(!process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY, 'Controlled test must not receive real credentials');
  const keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
  const key = controlled ? 'omh-fixture-marker-' + randomUUID() : process.env[keyName];
  assert.ok(key, 'Selected live provider credential required');
  console.log(controlled ? 'OMH_CONTROLLED_ACCEPTANCE_PROVIDER=ollama' : 'OMH_LIVE_ACCEPTANCE_PROVIDER=' + provider);
  assert.ok(process.env.OMH_TEST_APP && isAbsolute(process.env.OMH_TEST_APP), 'Installed application path required');
  assert.match(process.env.OMH_TEST_COMMIT || '', /^[a-f0-9]{40}$/);
  assert.match(process.env.OMH_TEST_PACKAGE_SHA256 || '', /^[a-f0-9]{64}$/);
  const installedApp = process.env.OMH_TEST_APP;
  const verifyArchive = process.env.OMH_TEST_VERIFY_PRODUCTION_ARCHIVE === '1';
  const testOverlap = process.env.OMH_TEST_WINDOWS_RECOVERY_OVERLAP === '1';
  assert.ok(!testOverlap || (verifyArchive && process.platform === 'win32'), 'Recovery overlap requires the verified Windows install');
  const asar = verifyArchive ? require('@electron/asar') : null;
  if (verifyArchive) {
    mark('verify-installed-production-archive');
    const resources=process.platform==='darwin'?join(dirname(installedApp),'..','Resources'):join(dirname(installedApp),'resources');
    verifyProductionArchive(asar, join(resources,'app.asar'));
    console.log('PASS: installed production archive has no recovery test barrier.');
  }
  const output = process.env.OMH_TEST_OUTPUT;
  assert.ok(output && isAbsolute(output), 'Evidence output directory required');
  const root = await mkdtemp(join(tmpdir(), 'omh-live-gui-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(name)));
  Object.assign(env, { [keyName]: key, XDG_CONFIG_HOME: join(root, 'config'),
    OMH_WORKSPACE: join(root, 'workspace'), OMH_STATE_DIR: join(root, 'state') });
  await mkdir(output, { recursive: true });
  await mkdir(env.XDG_CONFIG_HOME, { recursive: true });
  if (controlled) env.OMH_OLLAMA_MODEL = model;
  let app, fixture;
  let upstreamReason = 'unavailable';
  let upstreamStatus = null;
  async function launch({beforeWindow, extraEnv, executablePath=installedApp} = {}) {
    upstreamReason = 'unavailable';
    upstreamStatus = null;
    mark('electron-launch');
    app = await _electron.launch({ executablePath,
      args: ['--disable-gpu', ...(process.platform === 'linux' ? ['--password-store=gnome-libsecret'] : []), '--user-data-dir=' + join(root, 'profile')], env: {...env,...extraEnv}, timeout: 45000 });
    // The runtime emits a fixed, sanitized category on stderr. Capture only
    // that category, not raw provider data, prompts, or credentials.
    let stderrTail = '';
    app.process().stderr?.on('data', chunk => {
      stderrTail = (stderrTail + String(chunk)).slice(-4096);
      const matches = [...stderrTail.matchAll(/OMH chat stream interrupted: (gemini|openai|ollama) (incomplete|invalid-event|upstream-error|oversized|transport)(?: upstream-status=([45]\d{2}))?(?=\s|$)/g)].filter(match => match[1] === provider);
      if (matches.length) {
        const last = matches.at(-1);
        upstreamReason = last[2];
        upstreamStatus = last[3] ? Number(last[3]) : null;
      }
    });
    if(beforeWindow)await beforeWindow();
    mark('first-window');
    const page = await app.firstWindow({ timeout: 45000 });
    mark('composer-ready');
    await page.locator('.omh-shell .composer #message').waitFor({ timeout: 45000 });
    assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\//);
    mark('provider-available');
    await page.waitForFunction(id => {
      const opt = Array.from(document.querySelectorAll('#chat-provider option')).find(option => option.value === id);
      return !!opt && !opt.disabled;
    }, provider, { timeout: 30000 });
    return page;
  }
  try {
    if (controlled) fixture = await startFixture(key, 11434, {holdFirstDelta:true});
    let page = await launch();
    const checkpointFile = join(await app.evaluate(({app}) => app.getPath('userData')), 'chat-checkpoint.v1');
    const settings = async page => {
      await page.getByRole('button',{name:'Settings',exact:true}).click();
      await page.getByRole('main',{name:'Settings'}).waitFor();
    };
    await page.locator('.native-design .composer .orb-black').waitFor();
    const choose = async (page, action) => {
      await page.locator('[data-chat-privacy='+action+']').click();
      await page.locator('[data-chat-privacy=confirm]').click();
    };
    const modeIs = (page, enabled) => page.waitForFunction(enabled => window.omhDesktopChat.privacy().enabled===enabled, enabled);
    const closeSettings = page => page.getByRole('button',{name:'Done',exact:true}).click();
    mark('default-memory-only');
    await modeIs(page,false);
    await page.locator('#message').fill('not opted in yet');
    await page.waitForFunction(()=>window.omhDesktopChat.read()?.draft==='not opted in yet');
    await assert.rejects(readFile(checkpointFile),{code:'ENOENT'});
    await app.close();app=null;
    page=await launch();
    await modeIs(page,false);
    assert.equal(await page.locator('#message').inputValue(),'');
    await settings(page);
    await page.locator('[data-chat-privacy=enable]').click();
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    await modeIs(page,false);
    await assert.rejects(readFile(checkpointFile),{code:'ENOENT'});
    await choose(page,'enable');
    await modeIs(page,true);
    await closeSettings(page);
    mark('provider-metadata-isolation');
    const metadata = await page.evaluate(async () => {
      const res = await fetch('/api/chat', {cache:'no-store'});
      return {status:res.status,cacheControl:res.headers.get('cache-control'),body:await res.text()};
    });
    assert.equal(metadata.status, 200);
    assert.ok(metadata.cacheControl?.includes('no-store'), 'Provider metadata must not be cached');
    assert.ok(!metadata.body.includes(key), 'Credential exposed by provider metadata');
    const providers = JSON.parse(metadata.body).providers;
    assert.ok(Array.isArray(providers) && providers.some(p => p.id === provider && p.available === true));
    for (const provider of providers) {
      assert.equal(typeof provider.discovery,'boolean');
      assert.ok(Array.isArray(provider.models)&&provider.models.length<=33&&provider.models.every(id=>typeof id==='string'&&id.length<=96));
      assert.ok(!provider.available||provider.models.includes(provider.model));
      assert.ok(Object.keys(provider).sort().join(',') === 'available,discovery,id,label,model,models', 'Unexpected provider metadata fields');
    }
    mark('select-provider');
    await page.locator('#chat-provider').selectOption(provider);
    assert.equal(await page.locator('#chat-model [aria-label="Active model"]').innerText(),providers.find(p=>p.id===provider).model);
    let circularComposerVerified=false;
    const composer=page.locator('.composer');
    const add=composer.getByRole('button',{name:'Add photos or files',exact:true});
    const send=composer.getByRole('button',{name:'Send ↑',exact:true});
    const modelButton=composer.locator('#chat-model');
    async function assertCircular(control) {
      const geometry=await control.evaluate(button=>{
        const r=button.getBoundingClientRect(),style=getComputedStyle(button),svg=button.querySelector('svg[aria-hidden="true"]');
        const icon=svg?.getBoundingClientRect();
        return {width:r.width,height:r.height,radius:style.borderRadius,iconWidth:icon?.width,iconHeight:icon?.height,text:button.textContent.trim(),type:button.type};
      });
      assert.ok(geometry.width>=44&&geometry.width<=44.1&&geometry.height>=44&&geometry.height<=44.1);
      assert.equal(geometry.radius,'50%');
      assert.equal(geometry.iconWidth,20);assert.equal(geometry.iconHeight,20);assert.equal(geometry.text,'');
      return geometry.type;
    }
    if(controlled){
      mark('native-circular-composer');
      assert.equal(await page.evaluate(()=>typeof window.omhDesktopChat?.read==='function'),true);
      assert.equal(await assertCircular(add),'button');assert.equal(await assertCircular(send),'submit');
      assert.equal(await send.isDisabled(),true);
      const origin=new URL(page.url()).origin;
      let menuChatPosts=0,foreignRequests=0;
      const inspect=request=>{
        const url=new URL(request.url());
        if(['http:','https:'].includes(url.protocol)&&url.origin!==origin)foreignRequests++;
        if(url.origin===origin&&url.pathname==='/api/chat'&&request.method()==='POST')menuChatPosts++;
      };
      page.on('request',inspect);
      const blockForeign=route=>route.abort();
      const foreign=url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin;
      await page.route(foreign,blockForeign);
      const editor=composer.locator('#message');
      await editor.focus();await page.keyboard.press('Tab');assert.equal(await add.evaluate(e=>e===document.activeElement),true);
      assert.equal(await add.evaluate(e=>getComputedStyle(e).outlineStyle!=='none'&&parseFloat(getComputedStyle(e).outlineWidth)>=2),true);
      await page.keyboard.press('Enter');const attachment=page.getByRole('group',{name:'Add attachments'});
      await attachment.waitFor();
      for(const label of ['Camera','Photos','Files'])assert.equal(await attachment.getByRole('button',{name:label,exact:true}).isVisible(),true);
      await page.keyboard.press('Escape');await attachment.waitFor({state:'hidden'});
      assert.equal(await add.evaluate(e=>e===document.activeElement),true);
      await modelButton.click();const picker=page.locator('dialog.omh-model-picker');await picker.waitFor();
      await page.keyboard.press('Escape');await picker.waitFor({state:'hidden'});
      assert.equal(await modelButton.evaluate(e=>e===document.activeElement),true);
      assert.equal(menuChatPosts,0);assert.equal(foreignRequests,0);
      page.off('request',inspect);await page.unroute(foreign,blockForeign);
      circularComposerVerified=true;
    }
    const prompt = answerPrompt;
    mark('submit-live-request');
    const startedAt = performance.now();
    const responseEvent = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/chat', {timeout: 90000});
    await page.locator('#message').fill(prompt);
    await page.locator('.composer button[type=submit]').click();
    if (controlled) {
      await page.locator('.assistant-waiting .orb-purple[data-active=true]').waitFor();
      assert.equal(await page.locator('.composer canvas').count(),0,'The thinking orb cannot run in the composer');
      fixture.releaseFirstDelta();
    }
    const response = await responseEvent;
    let transport = 'pending';
    response.finished().then(error => { transport = error ? 'failed' : 'finished'; }, () => { transport = 'failed'; });
    mark('http-status');
    assert.ok(!JSON.stringify(response.request().headers()).includes(key), 'Credential in renderer request headers');
    assert.ok(!(response.request().postData() || '').includes(key), 'Credential in renderer request body');
    if (!response.ok()) {
      const payload = await response.json().catch(() => null);
      const upstream = typeof payload?.error === 'string' &&
        /^Provider request failed \(HTTP ([1-5][0-9]{2})\)$/.exec(payload.error);
      console.error('OMH_HTTP_DIAGNOSTICS=' + JSON.stringify({
        status: response.status(), upstreamStatus: upstream ? Number(upstream[1]) : null,
        elapsedMs: Math.round(performance.now() - startedAt)
      }));
      if (!controlled && provider === 'gemini' && response.status() === 502 && upstream?.[1] === '503') {
        throw new ConfirmedGemini503(stage);
      }
    }
    assert.ok(response.ok(), 'Live provider request failed');
    mark('stream-content-type');
    assert.match(response.headers()['content-type'] || '', /^application\/x-ndjson\b/, 'Not a streaming response');
    mark('incremental-render');
    const partialHandle = await page.waitForFunction(() => {
      const text = document.querySelector('.message.assistant > .message-body')?.textContent?.trim();
      return text && Array.from(document.querySelectorAll('.composer button')).some(b => (b.getAttribute('aria-label')||b.textContent) === 'Stop') ? text : false;
    }, null, {timeout: 90000});
    const partial = await partialHandle.jsonValue();
    await page.locator('article.assistant .orb-purple[data-drifting=true]').waitFor();
    assert.equal(await page.locator('.assistant-waiting').count(),0,'Thinking state must finish when the first text arrives');
    await partialHandle.dispose();
    mark('request-credential-isolation');
    assert.ok(!JSON.stringify(response.request().headers()).includes(key), 'Credential in renderer request headers');
    assert.ok(!(response.request().postData() || '').includes(key), 'Credential in renderer request body');
    fixture?.finish();
    mark('completed-reply');
    try {
      await page.waitForFunction(() => {
        const notice = document.querySelector('.notice')?.textContent || '';
        return notice.startsWith('Response from ') ||
          ['Provider response timed out.', 'Provider stream interrupted.', 'Reply ended before completion.'].includes(notice);
      }, null, { timeout: 90000 });
      assert.ok((await page.locator('.notice').innerText()).startsWith('Response from '), 'Live stream did not complete');
    } catch (error) {
      // Emit only fixed categories and counts, never provider messages, prompts,
      // response text, request headers, or credentials.
      const state = await page.evaluate(() => {
        const notice = document.querySelector('.notice')?.textContent || '';
        return {
          notice: !notice ? 'absent' : notice.startsWith('Response from ') ? 'completed' :
            notice === 'Reply stopped.' ? 'stopped' :
            notice === 'Provider response timed out.' ? 'provider-timeout' :
            notice === 'Provider stream interrupted.' ? 'provider-interrupted' :
            notice === 'Reply ended before completion.' ? 'missing-completion' : 'other',
          stopVisible: Array.from(document.querySelectorAll('.composer button')).some(b => (b.getAttribute('aria-label')||b.textContent) === 'Stop'),
          assistantCount: document.querySelectorAll('.message.assistant').length,
          userCount: document.querySelectorAll('.message.user').length,
          replyLength: document.querySelector('.message.assistant > .message-body')?.textContent?.length || 0
        };
      }).catch(() => ({ notice: 'renderer-unavailable' }));
      const interruption = await Promise.race([
        response.text().then(body => {
          for (const line of body.split('\n')) {
            try {
              const event = JSON.parse(line);
              if (event.error && ['incomplete','invalid-event','upstream-error','oversized','transport','provider-timeout'].includes(event.code)) return event.code;
            } catch {}
          }
          return 'unclassified';
        }).catch(() => 'unavailable'),
        new Promise(resolve => { const timer = setTimeout(() => resolve('unavailable'), 3000); timer.unref(); })
      ]);
      console.error('OMH_COMPLETION_DIAGNOSTICS=' + JSON.stringify({ transport, interruption, upstreamReason, upstreamStatus, partialLength: partial.length, ...state }));
      if (!controlled && provider === 'gemini' && upstreamReason === 'upstream-error' && upstreamStatus === 503 &&
          state.notice === 'provider-interrupted' && state.stopVisible === false && state.userCount === 1 &&
          state.assistantCount === 1 && state.replyLength > 0) {
        // Confirm recovery is correct before allowing a CI-only retry.
        // Real user conversations are never replayed by this test policy.
        await page.waitForFunction(expected => {
          const checkpoint = window.omhDesktopChat?.read();
          return checkpoint?.draft === expected && checkpoint.history?.length === 2 &&
            checkpoint.history[0].role === 'user' && checkpoint.history[0].content === expected &&
            checkpoint.history[0].incomplete === true && checkpoint.history[1].role === 'assistant' &&
            checkpoint.history[1].incomplete === true && checkpoint.history[1].content.length > 0;
        }, prompt, {timeout: 10000});
        throw new ConfirmedGemini503(stage);
      }
      throw error;
    }
    assert.equal(await page.locator('.message.user').count(), 1);
    assert.equal(await page.locator('.message.assistant').count(), 1);
    assert.equal(await page.locator('.message.user p').innerText(), prompt);
    const reply = await page.locator('.message.assistant > .message-body').innerText();
    assert.match(reply, /\bORBIT\b/i);
    const footer = page.locator('.message.assistant .reply-copy-footer');
    const copy = footer.getByRole('button', {name:'Copy reply', exact:true});
    await copy.waitFor({state:'visible'});
    assert.equal(await footer.getByRole('button').count(), 1, 'A model reply footer must be Copy-only');
    // Overwrite and paste only the disposable fixture response, never a live reply.
    if (controlled) {
      assert.equal(await page.evaluate(async()=>(await navigator.permissions.query({name:'clipboard-read'})).state),
        'denied', 'The Copy action must not grant Clipboard read permission');
      await copy.click();
      await page.locator('.message.assistant').getByText('Copied.', {exact:true}).waitFor({timeout:5000});
      const editor = page.locator('#message');
      assert.equal(await editor.inputValue(), '');
      await editor.focus();
      await page.keyboard.press(process.platform==='darwin'?'Meta+V':'Control+V');
      await page.waitForFunction(expected=>document.querySelector('#message')?.value===expected,
        'ORBIT continues into a complete reply.', {timeout:5000});
      await editor.fill('');
    }
    mark('stream-grew');
    assert.ok(reply.length > partial.length, 'No incremental rendered stream observed');
    mark('cancel-submit');
    await page.locator('#message').fill(cancelPrompt);
    await page.locator('.composer button[type=submit]').click();
    const stop = page.getByRole('button', {name:'Stop', exact:true});
    await stop.waitFor({timeout: 30000});
    if(controlled){
      assert.equal(await assertCircular(stop),'button');
      assert.equal(await add.isDisabled(),true);assert.equal(await modelButton.isDisabled(),true);
    }
    await page.waitForFunction(() => document.querySelectorAll('.message.assistant').length === 2, null, {timeout: 90000});
    mark('cancel-stop');
    await stop.click();
    await page.waitForFunction(() => document.querySelector('.notice')?.textContent === 'Reply stopped.', null, {timeout: 15000});
    assert.equal(await page.locator('.message.assistant').count(), 1);
    assert.equal(await page.locator('#message').inputValue(), cancelPrompt);
    if (fixture) {
      await fixture.verifyCancellation();
      assert.equal(circularComposerVerified,true);
      assert.equal(await send.isEnabled(),true);assert.equal(await add.isEnabled(),true);assert.equal(await modelButton.isEnabled(),true);
    }
    mark('draft-checkpoint');
    const draft = 'Unsaved live-chat test draft';
    await page.locator('#message').fill(draft);
    await page.waitForFunction(draft => window.omhDesktopChat.read()?.draft === draft, draft);
    mark('encrypted-checkpoint-file');
    const userData = await app.evaluate(({app}) => app.getPath('userData'));
    const ciphertext = await readFile(join(userData, 'chat-checkpoint.v1'));
    assert.ok(ciphertext.length > 0, 'Checkpoint ciphertext missing');
    for (const secret of [key, draft, prompt, reply]) {
      assert.ok(!ciphertext.includes(Buffer.from(secret, 'utf8')), 'Plaintext found in encrypted checkpoint');
      assert.ok(!ciphertext.includes(Buffer.from(secret, 'utf16le')), 'UTF-16 plaintext found in encrypted checkpoint');
    }
    mark('renderer-reload');
    await page.reload();
    await page.waitForFunction(() => {
      const s = window.omhDesktopChat?.read();
      return s?.history?.length === 2 && document.querySelector('.message.assistant')?.textContent?.toUpperCase().includes('ORBIT');
    });
    assert.equal(await page.locator('#message').inputValue(), draft);
    assert.equal(await page.locator('#chat-provider').inputValue(), provider);
    assert.ok(!(await page.evaluate(() => JSON.stringify(window.omhDesktopChat.read()) + document.body.innerText + JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).includes(key), 'Credential exposed in UI/checkpoint');
    mark('renderer-isolation-verified');
    await page.screenshot({ path: join(output, 'live-chat-renderer-reload.png') });
    await app.close(); app = null;
    mark('process-restart');
    let restarted = await launch();
    mark('durable-conversation');
    await restarted.waitForFunction(() => document.querySelectorAll('.message').length === 2, null, {timeout: 15000});
    assert.equal(await restarted.locator('.message.user p').innerText(), prompt);
    assert.equal(await restarted.locator('.message.assistant > .message-body').innerText(), reply);
    assert.equal(await restarted.locator('#message').inputValue(), draft);
    assert.equal(await restarted.locator('#chat-provider').inputValue(), provider);
    assert.ok(!(await restarted.evaluate(() => JSON.stringify(window.omhDesktopChat.read()) + document.body.innerText)).includes(key), 'Credential exposed after restart');
    mark('restart-isolation-verified');
    await restarted.screenshot({ path: join(output, 'full-restart.png') });
    if (process.platform === 'win32') {
      mark('duplicate-launch-preserves-profile-key');
      const profile = join(root, 'profile');
      assert.equal(userData, profile, 'Expected an isolated acceptance profile');
      await checkWindowsDuplicate(profile, process.env.OMH_TEST_APP, env);
    }
    if (testOverlap) {
      mark('stage-windows-recovery-test-copy');
      const executablePath = await stageWindowsRecoveryApp(asar, installedApp, root);
      const gate=join(userData,'ci-checkpoint-overlap');
      const readOwnerKey=async() => JSON.parse(await readFile(join(userData,'Local State'),'utf8')).os_crypt?.encrypted_key;
      const bad=Buffer.from('invalid encrypted overlap fixture');
      const valid=await readFile(checkpointFile);
      await app.close(); app=null;
      const originalKey=await readOwnerKey();
      assert.ok(originalKey,'Expected an existing OS-backed profile key');
      await writeFile(checkpointFile,bad);
      restarted=await launch({executablePath,extraEnv:{OMH_TEST_CHECKPOINT_OVERLAP:'1'}, beforeWindow:async()=>{
        mark('duplicate-launch-during-startup-recovery');
        const started=Date.now();
        while(true){
          try { assert.equal(await readFile(gate+'.waiting','utf8'),'decrypt'); break; }
          catch(error){ if(error.code!=='ENOENT'||Date.now()-started>=6000)throw error; await delay(50); }
        }
        const before=await app.evaluate(({app,BrowserWindow})=>({ownsProfile:app.hasSingleInstanceLock(),windows:BrowserWindow.getAllWindows().length,pid:process.pid}));
        assert.deepEqual({ownsProfile:before.ownsProfile,windows:before.windows},{ownsProfile:true,windows:0},'Primary must be recovering with no window');
        await checkWindowsDuplicate(userData,process.env.OMH_TEST_APP,env);
        const after=await app.evaluate(({app,BrowserWindow})=>({ownsProfile:app.hasSingleInstanceLock(),windows:BrowserWindow.getAllWindows().length,pid:process.pid}));
        assert.deepEqual(after,before,'Duplicate changed the primary or opened a window');
        assert.ok(await readOwnerKey()===originalKey,'Profile key differs after overlapping launch');
        assert.ok((await readFile(checkpointFile)).equals(bad),'Duplicate changed the protected checkpoint');
        await writeFile(checkpointFile,valid);
        await writeFile(gate+'.release','release',{flag:'wx'});
      }});
      await modeIs(restarted,true);
      assert.equal(await restarted.locator('.message.user p').innerText(),prompt);
      assert.equal(await restarted.locator('.message.assistant > .message-body').innerText(),reply);
      assert.equal(await restarted.locator('#message').inputValue(),draft);
      assert.equal(await restarted.locator('#chat-provider').inputValue(),provider);
      assert.equal(await restarted.evaluate(()=>window.omhDesktopChat.privacy().restoreBlocked),false);
      console.log('PASS: Windows duplicate exited during primary recovery; key, chat, draft and provider preserved.');
    }
    mark('unreadable-checkpoint-recovery');
    await app.close(); app=null;
    const validFile=await readFile(checkpointFile);
    const unreadable=Buffer.from('invalid encrypted fixture');
    await writeFile(checkpointFile,unreadable);
    restarted=await launch();
    mark('unreadable-checkpoint-cancel-retry');
    await restarted.getByRole('alert').filter({hasText:'Saved chats could not be loaded'}).waitFor();
    const memoryDraft='Session draft during recovery';
    await restarted.locator('#message').fill(memoryDraft);
    await settings(restarted);
    assert.equal(await restarted.locator('[data-chat-privacy=enable]').count(),0);
    const retry=restarted.getByRole('button',{name:'Retry loading saved chats',exact:true});
    await retry.click();
    await restarted.getByRole('button',{name:'Cancel',exact:true}).click();
    await closeSettings(restarted);
    assert.equal(await restarted.locator('#message').inputValue(),memoryDraft);
    mark('unreadable-checkpoint-failed-retry');
    await settings(restarted);
    await choose(restarted,'retry-restore');
    await restarted.getByRole('main',{name:'Settings'}).getByRole('alert').filter({hasText:'Could not change chat storage'}).waitFor();
    assert.ok((await readFile(checkpointFile)).equals(unreadable),'Failed retry replaced the protected file');
    assert.equal(await restarted.evaluate(()=>window.omhDesktopChat.read().draft),memoryDraft);
    await writeFile(checkpointFile,validFile);
    await restarted.locator('[data-chat-privacy=confirm]').click();
    await modeIs(restarted,true);
    await closeSettings(restarted);
    await restarted.waitForFunction(expected=>document.querySelector('#message').value===expected,draft);
    assert.equal(await restarted.locator('.message.user p').innerText(),prompt);
    assert.equal(await restarted.locator('.message.assistant > .message-body').innerText(),reply);
    assert.equal(await restarted.locator('#chat-provider').inputValue(),provider);
    assert.equal(await restarted.evaluate(()=>window.omhDesktopChat.privacy().restoreBlocked),false);
    mark('delete-one-chat');
    await restarted.getByRole('button',{name:'+ New',exact:true}).click();
    const survivor='Unrelated saved draft';
    await restarted.locator('#message').fill(survivor);
    await restarted.waitForFunction(draft=>window.omhDesktopChat.read()?.draft===draft,survivor);
    await settings(restarted);
    mark('saved-chat-search-and-pin');
    const saved=restarted.getByRole('list',{name:'Saved conversations',exact:true});
    const oldRow=saved.getByRole('listitem').filter({hasText:'Start with ORBIT'});
    assert.equal(await oldRow.count(),1);
    await oldRow.getByRole('button',{name:'Pin',exact:true}).click();
    assert.match(await saved.getByRole('listitem').first().innerText(),/Start with ORBIT/);
    assert.equal(await saved.getByRole('listitem').first().getByRole('button',{name:'Unpin',exact:true}).getAttribute('aria-pressed'),'true');
    const search=restarted.getByLabel('Search saved chats');
    await search.fill('sTaRt WiTh OrBiT');
    assert.equal(await saved.getByRole('listitem').count(),1);
    assert.match(await saved.getByRole('listitem').first().innerText(),/Start with ORBIT/);
    await search.fill('');
    const staleRevision=await restarted.evaluate(()=>window.omhDesktopChat.privacy().revision);
    await restarted.getByRole('button',{name:/^Delete Start with ORBIT/}).click();
    await restarted.locator('[data-chat-privacy=confirm]').click();
    await restarted.getByRole('button',{name:/^Delete Start with ORBIT/}).waitFor({state:'detached'});
    assert.equal(await restarted.evaluate(revision=>window.omhDesktopChat.write({providerId:'',draft:'stale renderer checkpoint',history:[]},revision),staleRevision),false);
    await app.close();app=null;
    let privatePage=await launch();
    await modeIs(privatePage,true);
    await privatePage.waitForFunction(draft=>document.querySelector('#message')?.value===draft,survivor);
    assert.equal(await privatePage.locator('.message').count(),0);
    await settings(privatePage);
    assert.equal(await privatePage.getByRole('button',{name:/^Delete Start with ORBIT/}).count(),0);
    mark('delete-all-chats-and-drafts');
    await choose(privatePage,'delete-all');
    await privatePage.waitForFunction(()=>window.omhDesktopChat.privacy().conversations.length===0&&window.omhDesktopChat.read()?.draft==='');
    await app.close();app=null;
    privatePage=await launch();
    await modeIs(privatePage,true);
    assert.equal(await privatePage.locator('#message').inputValue(),'');
    assert.equal(await privatePage.locator('.message').count(),0);
    assert.equal(await privatePage.evaluate(()=>window.omhDesktopChat.privacy().conversations.length),0);
    mark('disable-durable-chat-saving');
    await privatePage.locator('#message').fill('draft to remove on disable');
    await privatePage.waitForFunction(()=>window.omhDesktopChat.read()?.draft==='draft to remove on disable');
    await settings(privatePage);
    await choose(privatePage,'disable');
    await modeIs(privatePage,false);
    await assert.rejects(readFile(checkpointFile),{code:'ENOENT'});
    await app.close();app=null;
    privatePage=await launch();
    await modeIs(privatePage,false);
    assert.equal(await privatePage.locator('#message').inputValue(),'');
    assert.equal(await privatePage.locator('.message').count(),0);
    const afterDelete = await privatePage.evaluate(async ()=>(await fetch('/api/chat',{cache:'no-store'})).text());
    assert.ok(!afterDelete.includes(key));
    assert.ok(JSON.parse(afterDelete).providers.some(p=>p.id===provider&&p.available),'Provider configuration changed');
    let liveAttachmentFormats;
    if(!controlled){
      mark('live-attachment-contents');
      const marker=randomUUID().slice(0,8);
      await privatePage.locator('#chat-provider').selectOption(provider);
      await privatePage.getByLabel('Choose files',{exact:true}).setInputFiles({
        name:'verification.txt',mimeType:'text/plain',buffer:Buffer.from('The attachment verification word is '+marker)
      });
      await privatePage.getByRole('button',{name:'Remove verification.txt',exact:true}).waitFor();
      await privatePage.locator('#message').fill('Read verification.txt and reply only with its verification word.');
      await privatePage.locator('.composer button[type=submit]').click();
      await privatePage.waitForFunction(word=>document.querySelector('.message.assistant > .message-body')?.textContent.includes(word),marker,{timeout:90000});
      await privatePage.waitForFunction(()=>document.querySelector('.notice')?.textContent.startsWith('Response from '),null,{timeout:90000});
      console.log('PASS: live provider read the unique word in a selected file.');
      liveAttachmentFormats = await exerciseLiveAttachmentFormats(privatePage, provider, mark);
    }
    mark('write-result');
    await writeFile(join(output, 'result.json'), JSON.stringify({
      commit: process.env.OMH_TEST_COMMIT, installerSha256: process.env.OMH_TEST_PACKAGE_SHA256,
      platform: process.platform, mode, attempt,
      ...(controlled ? { controlledProvider: provider, controlledReplyRendered: true, upstreamCancellationObserved: true, circularComposerVisualAndAccessible: circularComposerVerified, attachmentMenuKeyboardFocus: true, modelPickerKeyboardFocus: true, circularStopObserved: true }
        : { liveProvider: provider, liveReplyRendered: true, liveAttachmentRead: true, liveAttachmentFormats }),
      rendererReloadRestoredChatAndDraft: true, fullProcessRestart: true,
      savedChatSearchAndPin:true, durableConversationPersistence: true, incrementalStreaming: true, cancellation: true, credentialAbsentFromUiAndCheckpoint: true, providerMetadataIsolation: true, checkpointCiphertextInspected: true, ...(process.platform === 'win32' ? {duplicateProfileKeyPreserved:true} : {}),
      ...(verifyArchive ? {productionArchiveHasNoRecoveryBarrier: true} : {}),
      ...(testOverlap ? {duplicateDuringStartupRecovery:true, overlapPrimary:'disposable-copy', overlapContender:'unmodified-installed-app'} : {}),
      privacyControls: {unreadableFilePreservedAndRecovered:true,defaultOffAfterRestart:true, explicitOptIn:true, individualDeletionAfterRestart:true, deleteAllAfterRestart:true, disableAfterRestart:true, providerConfigurationPreserved:true}
    }, null, 2));
    console.log('PASS: installed OpenUI ' + mode + ' ' + provider + ' incremental stream, cancellation, credential isolation and durable restart.');
  } finally {
    try { if (app) await app.close(); }
    finally {
      if (fixture) await fixture.close();
      await rm(root, { recursive: true, force: true });
    }
  }
}
async function runAcceptance() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await main(attempt);
      return;
    } catch (error) {
      if (!(error instanceof ConfirmedGemini503)) throw error;
      const evidence = {attempt, stage: error.atStage, provider: 'gemini', upstreamStatus: 503, outcome: 'upstream-unavailable'};
      await writeFile(join(process.env.OMH_TEST_OUTPUT, 'upstream-503-attempt-' + attempt + '.json'), JSON.stringify(evidence));
      console.error('OMH_LIVE_UPSTREAM_ATTEMPT=' + JSON.stringify(evidence));
      if (attempt === 3) throw error;
      // Each attempt uses a fresh disposable profile and the identical full
      // installed-binary assertions. No model switch, false success or replay
      // into a user's existing conversation. Bound to two retries.
      await delay(10000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 1000));
    }
  }
}
runAcceptance().catch(async error => {
  const category = /strict mode violation/.test(String(error?.message)) ? 'ambiguous-selector'
    : error?.name === 'TimeoutError' ? 'timeout'
    : error?.code === 'ERR_ASSERTION' ? 'assertion' : 'other';
  console.error('Installed OpenUI chat acceptance failed at fixed stage: ' + stage + ' (' + category + ')');
  process.exitCode = 1;
  const output = process.env.OMH_TEST_OUTPUT;
  if (output && isAbsolute(output)) {
    try {
      await mkdir(output, {recursive:true});
      await writeFile(join(output, 'failure.json'), JSON.stringify({stage, category, platform:process.platform}));
    } catch {
      console.error('Could not save sanitized failure evidence.');
    }
  }
});
