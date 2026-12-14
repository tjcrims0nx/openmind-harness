'use strict';
// The exact published Beta 3.1 and Beta 3.2 installers share one disposable
// OS-backed Electron profile. All persisted chat data is written by the real UI.
const assert = require('node:assert/strict');
const { _electron } = require('playwright-core');
const { createHash } = require('node:crypto');
const { mkdir, readFile, writeFile, realpath } = require('node:fs/promises');
const { join, isAbsolute } = require('node:path');
const root = process.env.OMH_UPGRADE_ROOT;
const appPath = process.env.OMH_TEST_APP;
const phase = process.argv[2];
const key = process.env.GEMINI_API_KEY;
const replySelector = phase==='baseline' ? '.message.assistant > div' : '.message.assistant > .message-body';
assert.ok(root && appPath && isAbsolute(root) && isAbsolute(appPath));
assert.ok(['baseline','candidate'].includes(phase));
assert.ok(key,'A live Gemini credential is required for upgrade verification');
const profile = join(root,'profile');
const workspace = join(profile,'workspace');
const settings = join(root,'config');
const legacy = join(settings,'opencode','opencode.json');
const native = join(settings,'openmind-harness','evidence.json');
const legacyData = JSON.stringify({model:'google/previous-model',mcp:{'unrelated-test':{type:'local',enabled:false,command:['unused']}}});
const memoryPath = join(workspace,'.omh','memory.json');
const memory = JSON.stringify({version:1,entries:[{id:'persisted-upgrade-note',title:'Older build note',
  content:'old saved state fixture',scope:'project',createdAt:'2026-01-01T00:00:00.000Z'}]});
const workspaceFile = join(workspace,'upgrade-sentinel.txt');
const workspaceText = 'existing workspace data: preserve these bytes';
const checkpoint = join(profile,'chat-checkpoint.v1');
const expected = join(root,'private-baseline-checkpoint');
const prompt = 'Reply with the single word ORBIT, then one short sentence defining an orbit.';
const draft = 'Unsent draft from the publicly released Beta 3.1';
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(name)));
let app, stage = 'setup';
function mark(name) { stage=name; console.log('OMH_UPGRADE_STAGE='+phase+':'+name); }
async function start({credential=true}={}) {
  app=await _electron.launch({executablePath:appPath,args:['--disable-gpu','--user-data-dir='+profile,
    ...(process.platform==='linux'?['--password-store=gnome-libsecret']:[])],
    env:{...env,XDG_CONFIG_HOME:settings,...(credential?{GEMINI_API_KEY:key}:{})},timeout:45000});
  const page=await app.firstWindow({timeout:45000});
  await page.locator('#message').waitFor({timeout:45000});
  mark('native-profile-path');
  const directory=await app.evaluate(({app})=>app.getPath('userData'));
  assert.equal(await realpath(directory),await realpath(profile),'Unexpected Electron profile');
  assert.match(page.url(),/^http:\/\/127\.0\.0\.1:\d+\//);
  mark('provider-metadata-isolation');
  const metadata=await page.evaluate(async()=>{const r=await fetch('/api/chat',{cache:'no-store'});return {status:r.status,body:await r.text()};});
  assert.equal(metadata.status,200);
  assert.ok(!metadata.body.includes(key),'Credential disclosed by metadata');
  assert.equal(JSON.parse(metadata.body).providers.some(p=>p.id==='gemini'&&p.available),credential,'Provider availability differs from supplied configuration');
  mark('workspace-memory-visible');
  const state=await page.evaluate(async()=>await (await fetch('/api/state')).json());
  assert.ok(state.memory.some(entry=>entry.id==='persisted-upgrade-note'&&entry.title==='Older build note'),'Old runtime state not visible');
  return page;
}
async function stop(){await app.close();app=null;}
async function confirmFiles() {
  assert.equal(await readFile(memoryPath,'utf8'),memory);
  assert.equal(await readFile(legacy,'utf8'),legacyData);
  assert.equal(await readFile(workspaceFile,'utf8'),workspaceText);
  await assert.rejects(readFile(native),{code:'ENOENT'});
}
async function readCiphertext() {
  const bytes=await readFile(checkpoint);
  assert.ok(bytes.length,'Missing encrypted checkpoint');
  for(const value of [key,prompt,draft]){
    assert.ok(!bytes.includes(Buffer.from(value))&&!bytes.includes(Buffer.from(value,'utf16le')),'Plaintext found in checkpoint');
  }
  return bytes;
}
async function profileKeyHash() {
  if(process.platform!=='win32')return null;
  const saved=JSON.parse(await readFile(join(profile,'Local State'),'utf8')).os_crypt?.encrypted_key;
  assert.ok(saved,'Windows profile encryption key unavailable');
  return createHash('sha256').update(saved).digest('hex');
}
async function savedConversation(page,reply) {
  mark('restored-encryption-consent');
  await page.waitForFunction(()=>window.omhDesktopChat.privacy().enabled && !window.omhDesktopChat.privacy().restoreBlocked);
  await page.waitForFunction(()=>document.querySelectorAll('.message').length===2);
  mark('restored-transcript-and-draft');
  assert.ok((await page.locator('.message.user p').innerText())===prompt,'Saved prompt missing');
  assert.ok((await page.locator(replySelector).innerText())===reply,'Saved reply changed');
  assert.ok((await page.locator('#message').inputValue())===draft,'Saved draft missing');
  assert.equal(await page.locator('#chat-provider').inputValue(),'gemini');
  mark('restored-renderer-credential-isolation');
  const surfaces=await page.evaluate(()=>document.body.innerText+JSON.stringify(window.omhDesktopChat.read())+
     JSON.stringify(localStorage)+JSON.stringify(sessionStorage));
  assert.ok(!surfaces.includes(key),'Credential found in renderer or chat state');
}
async function main() {
  if(phase==='baseline'){
    await mkdir(join(workspace,'.omh'),{recursive:true});
    await mkdir(join(settings,'opencode'),{recursive:true});
    await Promise.all([writeFile(memoryPath,memory,{flag:'wx'}),writeFile(legacy,legacyData,{flag:'wx'}),writeFile(workspaceFile,workspaceText,{flag:'wx'})]);
    await confirmFiles();
    let page=await start();
    mark('explicit-opt-in');
    assert.equal(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled),false);
    await assert.rejects(readFile(checkpoint),{code:'ENOENT'});
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    await page.getByRole('main',{name:'Settings'}).waitFor();
    await page.locator('[data-chat-privacy=enable]').click();
    await page.locator('[data-chat-privacy=confirm]').click();
    await page.waitForFunction(()=>window.omhDesktopChat.privacy().enabled);
    await page.getByRole('button',{name:'Done',exact:true}).click();
    mark('live-baseline-reply');
    await page.locator('#chat-provider').selectOption('gemini');
    const response=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/chat',{timeout:90000});
    await page.locator('#message').fill(prompt);
    await page.locator('.composer button[type=submit]').click();
    const result=await response;
    assert.ok(result.ok(),'Live provider HTTP '+result.status());
    await page.waitForFunction(()=>document.querySelector('.notice')?.textContent.startsWith('Response from '),null,{timeout:90000});
    const reply=await page.locator(replySelector).innerText();
    assert.ok(/\bORBIT\b/i.test(reply),'Live baseline reply was not rendered');
    await page.locator('#message').fill(draft);
    await page.waitForFunction(d=>window.omhDesktopChat.read()?.draft===d,draft);
    await savedConversation(page,reply);
    await stop();
    mark('baseline-cold-restart');
    page=await start();
    await savedConversation(page,reply);
    await stop();
    const ciphertext=await readCiphertext();
    await writeFile(expected,JSON.stringify({reply,checkpointSha:createHash('sha256').update(ciphertext).digest('hex'),keySha:await profileKeyHash()}),{flag:'wx',mode:0o600});
  }else{
    mark('installer-left-profile-intact');
    const baseline=JSON.parse(await readFile(expected,'utf8'));
    assert.ok(JSON.parse(await readFile(join(root,'baseline.json'),'utf8')).baselineRestartVerified);
    assert.equal(createHash('sha256').update(await readCiphertext()).digest('hex'),baseline.checkpointSha,'Installer changed the encrypted chat before first launch');
    assert.ok((await profileKeyHash())===baseline.keySha,'Installer changed the Windows profile key');
    await confirmFiles();
    for(const name of ['first-upgraded-launch','upgraded-cold-restart']){
      mark(name);
      const page=await start();
      await savedConversation(page,baseline.reply);
      await stop();
      await readCiphertext();
      assert.ok((await profileKeyHash())===baseline.keySha,'Upgraded app changed the Windows profile key');
    }
    await confirmFiles();
  }
  await writeFile(join(root,phase+'.json'),JSON.stringify({
    platform:process.platform,phase,workspacePreserved:true,legacyConfigPreserved:true,legacyRegistrationAutoImported:false,
    savedRuntimeStateReadable:true,externalCredentialRecognized:true,externalCredentialAbsentFromRenderer:true,
    ...(phase==='baseline'?{baselineRestartVerified:true,baselineChatPersisted:true}:
      {encryptedChatUnchangedBeforeFirstLaunch:true,postUpgradeChatAndDraftRestored:true,postUpgradeRestartVerified:true,consentPreserved:true,
       ...(process.platform==='win32'?{windowsProfileKeyPreserved:true}:{})})
  },null,2),{flag:'wx'});
  console.log('PASS: '+phase+' workspace, settings, encrypted conversation and draft verified on '+process.platform+'.');
}
main().catch(error=>{
  const status=/^Live provider HTTP ([45]\d{2})$/.exec(error.message)?.[1];
  console.error('Desktop upgrade failed at '+phase+':'+stage+(status?' (provider HTTP '+status+')':''));
  process.exitCode=1;
}).finally(async()=>{if(app)await stop();});
