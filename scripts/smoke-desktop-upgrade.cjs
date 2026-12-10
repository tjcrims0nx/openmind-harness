'use strict';
// Exercises two installed builds with a disposable, identical Electron profile.
const assert = require('node:assert/strict');
const { _electron } = require('playwright-core');
const { mkdir, readFile, writeFile, realpath } = require('node:fs/promises');
const { join, isAbsolute } = require('node:path');
const { startFixture, model, answerPrompt, cancelPrompt } = require('./installed-chat-fixture.cjs');
const root = process.env.OMH_UPGRADE_ROOT;
const appPath = process.env.OMH_TEST_APP;
const phase = process.argv[2];
assert.ok(root && appPath && isAbsolute(root) && isAbsolute(appPath));
assert.ok(['baseline','candidate'].includes(phase));
const marker = 'omh-only-synthetic-upgrade-credential';
const profile = join(root, 'profile');
const workspace = join(profile, 'workspace');
const settingsHome = join(root, 'config');
const legacyConfig = join(settingsHome, 'opencode', 'opencode.json');
const nativeConfig = join(settingsHome, 'openmind-harness', 'evidence.json');
const legacySettings = JSON.stringify({model:'google/previous-model',mcp:{'unrelated-test':{type:'local',enabled:false,command:['unused']}}});
const memoryPath = join(workspace,'.omh','memory.json');
const memory = JSON.stringify({version:1,entries:[{id:'persisted-upgrade-note',title:'Older build note',
  content:'old saved state fixture',scope:'project',createdAt:'2026-01-01T00:00:00.000Z'}]});
const workspaceText = 'existing workspace data: preserve these bytes';
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(name)));
Object.assign(env, {XDG_CONFIG_HOME:settingsHome,GEMINI_API_KEY:marker,OMH_OLLAMA_MODEL:model});
let app, fixture;
async function start() {
  app=await _electron.launch({executablePath:appPath,args:['--disable-gpu','--user-data-dir='+profile,
    ...(process.platform==='linux'?['--password-store=gnome-libsecret']:[])],env,timeout:45000});
  const page=await app.firstWindow({timeout:45000});
  await page.locator('#message').waitFor({timeout:45000});
  const info=await app.evaluate(({app})=>({data:app.getPath('userData')}));
  assert.equal(await realpath(info.data),await realpath(profile),'Installer changed the effective test profile');
  const metadata=await page.evaluate(async()=>{const r=await fetch('/api/chat');return {status:r.status,body:await r.text()};});
  assert.equal(metadata.status,200);
  assert.ok(!metadata.body.includes(marker));
  assert.ok(JSON.parse(metadata.body).providers.some(p=>p.id==='gemini'&&p.available));
  const state = await page.evaluate(async()=>await (await fetch('/api/state')).json());
  assert.ok(state.memory.some(entry=>entry.id==='persisted-upgrade-note'&&entry.title==='Older build note'),
    'Previously saved runtime state not visible');
  return page;
}
async function stop() { await app.close(); app=null; }
async function chat(page) {
  await page.locator('#chat-provider').selectOption('ollama');
  await page.locator('#message').fill(answerPrompt);
  await page.locator('.composer button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('.message.assistant')?.textContent.includes('ORBIT'),
    null,{timeout:15000});
  fixture.finish();
  await page.waitForFunction(()=>document.querySelector('.notice')?.textContent.startsWith('Response from '),
    null,{timeout:15000});
  const reply=await page.locator('.message.assistant').innerText();
  assert.match(reply,/complete reply/);
  await page.locator('#message').fill(cancelPrompt); // retained as an unsent draft, not submitted
  assert.ok(!(await page.evaluate(()=>document.body.innerText+JSON.stringify(localStorage)+JSON.stringify(sessionStorage))).includes(marker));
}
async function main() {
  if(phase==='baseline'){
    await mkdir(join(workspace,'.omh'),{recursive:true});
    await writeFile(memoryPath,memory,{flag:'wx'});
    await mkdir(join(settingsHome,'opencode'),{recursive:true});
    await writeFile(legacyConfig,legacySettings,{flag:'wx'});
    await writeFile(join(workspace,'upgrade-sentinel.txt'),workspaceText,{flag:'wx'});
  }else{
    assert.ok(JSON.parse(await readFile(join(root,'baseline.json'),'utf8')).baselineRestartVerified);
  }
  assert.equal(await readFile(memoryPath,'utf8'),memory);
  assert.equal(await readFile(legacyConfig,'utf8'),legacySettings);
  assert.equal(await readFile(join(workspace,'upgrade-sentinel.txt'),'utf8'),workspaceText);
  if(phase==='candidate') await assert.rejects(readFile(join(profile,'chat-checkpoint.v1')),{code:'ENOENT'});
  fixture=await startFixture(marker);
  let page=await start();
  await chat(page);
  await stop();
  page=await start();
  if(phase==='baseline'){
    assert.equal(await page.locator('.message').count(),0,'Baseline unexpectedly persisted chat; update migration coverage');
    await assert.rejects(readFile(join(profile,'chat-checkpoint.v1')),{code:'ENOENT'});
  }else{
    await page.waitForFunction(()=>document.querySelector('.message.assistant')?.textContent.includes('complete reply'),null,{timeout:15000});
    assert.equal(await page.locator('#message').inputValue(),cancelPrompt);
    assert.equal(await page.locator('#chat-provider').inputValue(),'ollama');
    const ciphertext=await readFile(join(profile,'chat-checkpoint.v1'));
    assert.ok(ciphertext.length&&!ciphertext.includes(Buffer.from(answerPrompt))&&!ciphertext.includes(Buffer.from(marker)));
    await assert.rejects(readFile(nativeConfig),{code:'ENOENT'}); // legacy registration is not silently activated
  }
  assert.equal(await readFile(memoryPath,'utf8'),memory);
  assert.equal(await readFile(legacyConfig,'utf8'),legacySettings);
  assert.equal(await readFile(join(workspace,'upgrade-sentinel.txt'),'utf8'),workspaceText);
  await writeFile(join(root,phase+'.json'),JSON.stringify({
    platform:process.platform,phase,workspacePreserved:true,legacyConfigPreserved:true,savedRuntimeStateReadable:true,
    externalCredentialRecognized:true,externalCredentialAbsentFromRenderer:true,
    ...(phase==='baseline'?{baselineRestartVerified:true,baselineChatPersisted:false}
      :{postUpgradeChatAndDraftRestored:true,legacyRegistrationAutoImported:false})
  },null,2),{flag:'wx'});
}
main().catch(error=>{console.error('Desktop upgrade '+phase+' failed:',error.code||error.name);process.exitCode=1;})
  .finally(async()=>{try{if(app)await stop();}finally{if(fixture)await fixture.close();}});
