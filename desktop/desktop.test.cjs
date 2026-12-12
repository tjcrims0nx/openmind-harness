'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {join}=require('node:path');
const root=join(__dirname,'..');
const main=readFileSync(join(__dirname,'main.cjs'),'utf8');
const config=require('./package.json');
require('./attachments.test.cjs');
require('./documents.test.cjs');
require('./document-context.test.cjs');
require('./python-audit.test.cjs');
require('./python-execution.test.cjs');
require('./python-wasi-runtime.test.cjs');
test('desktop entry bundles local OMH runtime on every OS',()=>{
 assert.equal(config.main,'main.cjs');
 assert.match(main,/OMH_DASHBOARD_PORT:'0'/);
 assert.match(main,/ELECTRON_RUN_AS_NODE:'1'/);
 assert.match(main,/app\.isPackaged/);
 assert.match(main,/127\\\.0\\\.0\\\.1/);
 assert.ok(config.build.extraResources.some(x=>x.to==='omh-runtime/modules'));
 assert.ok(config.build.extraResources.some(x=>x.to==='omh-runtime/lib'));
 assert.ok(config.build.extraResources.some(x=>x.to==='omh-runtime/plugins/omjb-mcp'));
 assert.ok(!config.build.extraResources.some(x=>x.to==='omh-runtime/dashboard'));
 assert.ok(existsSync(join(root,'plugins','omjb-mcp','server.mjs')));
 assert.ok(existsSync(join(root,'plugins','omjb-mcp','query.py')));
 assert.deepEqual(config.build.extraResources.find(x=>x.to==='omh-runtime/scripts')?.filter,
  ['migrate-evidence-audit.mjs','omh-dashboard.mjs','provision-native-evidence.mjs']);
});
test('renderer uses isolated sandbox and restricts navigations',()=>{
 assert.match(main,/nodeIntegration:false,contextIsolation:true,sandbox:true/);
 assert.match(main,/webSecurity:true/);
 assert.match(main,/setWindowOpenHandler/);
 assert.match(main,/will-navigate/);
 assert.match(main,/windowRef.loadURL\(dashboardURL \?\?/,'a reopened window loads the running dashboard');
 assert.match(main,/setPermissionRequestHandler/);
 assert.doesNotMatch(main,/--no-sandbox/);
});
test('build output includes branded installers on Windows and Linux',()=>{
 for(const command of ['dist:win','dist:linux'])assert.ok(config.scripts[command]);
 assert.deepEqual(config.build.win.target,['nsis','portable']);
 assert.notEqual(config.build.portable?.artifactName,undefined,'portable must have its own filename');
 assert.notEqual(config.build.portable.artifactName,config.build.artifactName);
 assert.equal(config.build.mac,undefined);
 assert.equal(config.scripts['dist:mac'],undefined);
 assert.deepEqual(config.build.linux.target,['AppImage','deb']);
 assert.match(readFileSync(join(__dirname,'make-icon.cjs'),'utf8'),/'assets','brand','app-icon\.webp/);
 assert.doesNotMatch(readFileSync(join(__dirname,'make-icon.cjs'),'utf8'),/dashboard/);
 assert.ok(existsSync(join(root,'assets','brand','app-icon.webp')));
});
test('chat is the default dashboard screen with provider selection',()=>{
 // OpenUI coverage (replaces the former legacy-dashboard assertions):
 // the single served workspace is the OpenUI chat in frontend-next/src/App.tsx.
 const app=readFileSync(join(root,'frontend-next','src','App.tsx'),'utf8');
 assert.match(app,/id="chat-provider"/);
 assert.match(app,/id="message"/);
 assert.match(app,/className="composer"/);
 assert.match(app,/\/api\/chat/);
 assert.match(app,/X-OMH-CSRF/);
 // No legacy dashboard may be served or packaged.
 assert.ok(!existsSync(join(root,'dashboard','index.html')),'legacy dashboard/index.html must not exist');
 assert.ok(!existsSync(join(root,'dashboard','dashboard.js')),'legacy dashboard/dashboard.js must not exist');
});

test('durable checkpoint retains authorization and rejects insecure storage',()=>{
 assert.match(main,/safeStorage\.isEncryptionAvailable\(\)/);
 assert.match(main,/\['gnome_libsecret','kwallet','kwallet5','kwallet6'\]\.includes\(safeStorage\.getSelectedStorageBackend\(\)\)/);
 assert.match(main,/const encoded=JSON\.stringify\(snapshot\);[\s\S]*?safeStorage\.encryptString\(encoded\)/);
 assert.match(main,/safeStorage\.decryptString\(encrypted\)/);
 assert.match(main,/openSync\(temporary,'wx',0o600\)/);
 assert.match(main,/fsyncSync\(fd\);[\s\S]*?renameSync\(temporary,path\)/);
 assert.match(main,/if\(isWorkspaceSender\(event\)\)\{\s*const snapshot=validatedChatCheckpoint\(value\)/);
 assert.match(main,/chatCheckpoint=snapshot;\s*accepted=true;[^\n]*\n\s*if\(savingChats\)reportCheckpointPersistence\(persistChatCheckpoint\(envelope\(snapshot\)\)\)/);
 assert.match(main,/event.returnValue=isWorkspaceSender\(event\)\?chatCheckpoint:null/);
 assert.match(main,/checkpointBlocked=true/);
 assert.match(main,/await restoreChatCheckpoint\(\);\s*if\(quitting\)return;\s*menu\(\)/);
});

test('checkpoint failure warns once until durable writes recover',async()=>{
 const vm=require('node:vm');
 const source=main.slice(main.indexOf('let checkpointWarningShown=false;'),main.indexOf('function checkpointPath()'));
 const warnings=[];
 const context={windowRef:{isDestroyed:()=>false},dialog:{showMessageBox:async(_window,options)=>{warnings.push(options);}},console};
 vm.createContext(context);
 vm.runInContext(source,context);
 for(const durable of [true,false,false,true,false])context.reportCheckpointPersistence(durable);
 assert.equal(warnings.length,2);
 assert.equal(warnings[0].type,'warning');
 assert.match(warnings[0].message,/memory only/);
 assert.match(warnings[0].detail,/may be lost/);
});

function checkpointHarness(t,decryptString){
 const vm=require('node:vm');
 const fs=require('node:fs');
 const profile=fs.mkdtempSync(join(require('node:os').tmpdir(),'omh-checkpoint-'));
 t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));
 const file=join(profile,'chat-checkpoint.v1');
 fs.writeFileSync(file,'fixture ciphertext');
 const messages=[];
 const app={on(){},getPath:()=>profile,requestSingleInstanceLock:()=>false,quit(){},exit(){}};
 const safeStorage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',decryptString};
 const context=vm.createContext({
  require:name=>name==='electron'?{app,ipcMain:{on(){},handle(){}},safeStorage}:require(name),
  process,Buffer,console:{error:message=>messages.push(message)},setTimeout:callback=>queueMicrotask(callback)
 });
 vm.runInContext(main,context);
 return {context,file,messages,app};
}

test('encrypted chat checkpoint round-trips document turns with their local-only flag',async t=>{
 const active={providerId:'ollama',draft:'',history:[
  {role:'user',content:'Read this source',localOnly:true},
  {role:'assistant',content:'Quoted source text',localOnly:true}
 ]};
 const stored=JSON.stringify({version:2,consent:true,activeId:require('node:crypto').randomUUID(),active,archived:[]});
 const {context}=checkpointHarness(t,()=>stored);
 assert.equal(context.loadChatCheckpoint(),'restored');
 assert.deepEqual(JSON.parse(require('node:vm').runInContext('JSON.stringify(chatCheckpoint)',context)),active);
 assert.equal(context.validatedChatCheckpoint({providerId:'',draft:'',history:[{role:'assistant',content:'a',localOnly:'true'}]}),null);
});

test('startup retries temporary decryption failure before loading the saved conversation',async t=>{
 const active={providerId:'ollama',draft:'saved draft',history:[]};
 const saved=JSON.stringify({version:2,consent:true,activeId:require('node:crypto').randomUUID(),active,archived:[]});
 let attempts=0;
 const {context,messages}=checkpointHarness(t,()=>{
  if(++attempts===1)throw Error('synthetic provider detail');
  return saved;
 });
 await context.restoreChatCheckpoint();
 assert.equal(attempts,2);
 assert.equal(context.privacyState().enabled,true);
 assert.equal(context.privacyState().restoreBlocked,false);
 assert.equal(context.privacyState().conversations[0].title,active.draft);
 assert.deepEqual(messages,[]);
});

test('failed restore is bounded, sanitized and keeps the original file protected',async t=>{
 let attempts=0;
 const {context,file,messages}=checkpointHarness(t,()=>{
  attempts++;
  throw Error('synthetic sensitive detail');
 });
 await context.restoreChatCheckpoint();
 assert.equal(attempts,3);
 assert.equal(context.privacyState().enabled,false);
 assert.equal(context.privacyState().restoreBlocked,true);
 assert.deepEqual(messages,['OMH checkpoint restore failed (decrypt); existing file preserved']);
 assert.equal(context.changeChatPrivacy('enable',null,0),null);
 assert.equal(context.changeChatPrivacy('retry-restore',null,0),null);
 assert.equal(readFileSync(file,'utf8'),'fixture ciphertext');
 require('node:fs').unlinkSync(file);
 assert.equal(context.changeChatPrivacy('retry-restore',null,0),null);
 assert.equal(context.privacyState().restoreBlocked,true);
});

test('unavailable profile directory leaves the desktop in memory-only mode',async t=>{
 const {app,context,messages}=checkpointHarness(t,()=>assert.fail('No file to decrypt'));
 app.getPath=()=>{throw Error('private profile path');};
 await context.restoreChatCheckpoint();
 assert.equal(context.privacyState().enabled,false);
 assert.equal(context.privacyState().restoreBlocked,true);
 assert.deepEqual(messages,['OMH checkpoint restore failed (profile); existing file preserved']);
});

test('native desktop resource allowlists contain every static local runtime import',()=>{
 const {posix}=require('node:path');
 const resources=config.build.extraResources.filter(x=>x.to!=='omh-runtime/frontend-next/dist');
 const allowed=new Set();
 for(const resource of resources){
  assert.ok(Array.isArray(resource.filter)&&resource.filter.length);
  for(const file of resource.filter){
   assert.doesNotMatch(file,/[*?!]/,'runtime allowlist must be explicit');
   const path=posix.join(resource.from.replace(/^\.\.\//,''),file);
   assert.ok(existsSync(join(root,path)),'missing allowlisted resource '+path);
   allowed.add(path);
  }
 }
 for(const path of allowed){
  if(!path.endsWith('.mjs'))continue;
  const source=readFileSync(join(root,path),'utf8');
  for(const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\()\s*['"](\.[^'"]+)['"]/g)){
   const dependency=posix.normalize(posix.join(posix.dirname(path),match[1]));
   assert.ok(allowed.has(dependency),path+' imports unpackaged '+dependency);
  }
 }
 for(const path of ['modules/bridge-audit/LICENSE','modules/bridge-audit/UPSTREAM.md','scripts/migrate-evidence-audit.mjs','scripts/provision-native-evidence.mjs'])
  assert.ok(allowed.has(path),'required migration or attribution resource missing');
 for(const path of ['modules/omjb-portable-transport.mjs','modules/agent-runner.mjs','modules/opencode-session.mjs','scripts/install-omh-runtime.mjs'])
  assert.ok(!allowed.has(path),'retired code must not be bundled');
 for(const path of ["scripts/delete-env.sh","commands/delete-env.md","scripts/set-custom-endpoint.sh","commands/custom-endpoint.md","scripts/set-autonomy.sh","plugins/openmind-guard/index.js","eval/run.sh","scripts/antigravity-bridge.mjs","scripts/antigravity-login.mjs"]){
  assert.ok(!existsSync(join(root,path)),'retired source must not return: '+path);
  assert.ok(!allowed.has(path),'retired source must not be bundled: '+path);
 }
});

test('production ASAR rejects recovery instrumentation and staging leaves installed payload intact', async () => {
 const {mkdtemp,mkdir,readFile,rm,writeFile}=require('node:fs/promises');
 const {tmpdir}=require('node:os');
 const {verifyProductionArchive}=require('./production-archive.cjs');
 const {instrumentEntry,stageWindowsRecoveryApp}=require('../scripts/checkpoint-overlap-fixture.cjs');
 const asar=require('@electron/asar');
 const temp=await mkdtemp(join(tmpdir(),'omh-archive-separation-'));
 try{
  const source=join(temp,'source');
  const installed=join(temp,'installed');
  const scratch=join(temp,'scratch');
  const resources=join(installed,'resources');
  await Promise.all([mkdir(source),mkdir(resources,{recursive:true}),mkdir(scratch)]);
  const app=join(installed,'OpenMind Harness.exe');
  const archive=join(resources,'app.asar');
  await Promise.all([writeFile(app,'executable fixture'),writeFile(join(source,'main.cjs'),main),writeFile(join(source,'chat-preload.cjs'),'preload fixture')]);
  await asar.createPackage(source,archive);
  assert.equal(verifyProductionArchive(asar,archive),main);
  const original=await readFile(archive);
  const staged=await stageWindowsRecoveryApp(asar,app,scratch);
  const instrumented=join(scratch,'recovery-only-app','resources','app.asar');
  assert.equal(staged,join(scratch,'recovery-only-app','OpenMind Harness.exe'));
  assert.equal((await readFile(staged,'utf8')),'executable fixture');
  assert.deepEqual(await readFile(archive),original);
  assert.equal(asar.extractFile(instrumented,'main.cjs').toString('utf8'),instrumentEntry(main));
  assert.equal(asar.extractFile(instrumented,'chat-preload.cjs').toString('utf8'),'preload fixture');
  assert.throws(()=>verifyProductionArchive(asar,instrumented),/barrier is present/);
  assert.throws(()=>instrumentEntry('wrong source'),/one checkpoint recovery retry boundary/);
  await writeFile(join(source,'main.cjs'),main+'\n// unrelated alteration\n');
  const wrongSource=join(temp,'wrong-source.asar');
  await asar.createPackage(source,wrongSource);
  assert.throws(()=>verifyProductionArchive(asar,wrongSource),/differs from the verified source/);
 }finally{
  await rm(temp,{recursive:true,force:true});
 }
});
