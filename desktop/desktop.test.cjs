'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {join}=require('node:path');
const root=join(__dirname,'..');
const main=readFileSync(join(__dirname,'main.cjs'),'utf8');
const config=require('./package.json');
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
test('build output includes branded installers on Windows, Linux and Apple Silicon macOS',()=>{
 for(const command of ['dist:win','dist:linux','dist:mac'])assert.ok(config.scripts[command]);
 assert.deepEqual(config.build.win.target,['nsis','portable']);
 assert.notEqual(config.build.portable?.artifactName,undefined,'portable must have its own filename');
 assert.notEqual(config.build.portable.artifactName,config.build.artifactName);
 assert.deepEqual(config.build.mac.target,['dmg']);
 assert.deepEqual(config.build.mac.extraResources,[{from:'../modules/bin/omh-verify-owned-process',to:'omh-runtime/modules/bin/omh-verify-owned-process'}]);
 assert.equal(config.scripts['predist:mac'],'bash ../scripts/build-macos-evidence-owner.sh');
 assert.match(config.scripts['dist:mac'],/--mac dmg --arm64 --publish never/);
 assert.match(config.scripts['dist:mac'],/-c\.mac\.identity=- .* -c\.mac\.notarize=false/);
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
 const handlers=new Map();
 const ipcMain={on(){},handle(channel,callback){
  assert.equal(handlers.has(channel),false,'duplicate IPC handler: '+channel);
  handlers.set(channel,callback);
 }};
 const context=vm.createContext({
  require:name=>name==='electron'?{app,ipcMain,safeStorage}:require(name),
  process,Buffer,console:{error:message=>messages.push(message)},setTimeout:callback=>queueMicrotask(callback)
 });
 vm.runInContext(main,context);
 return {context,file,messages,app,handlers};
}

test('camera IPC is registered but refuses an unauthorized sender',async t=>{
 const {handlers}=checkpointHarness(t,()=>{throw Error('unexpected checkpoint access');});
 const request=handlers.get('omh:request-camera');
 assert.equal(typeof request,'function');
 assert.equal(await request({senderFrame:{},sender:{}}),false);
});

test('sanitized clipboard write is limited to the current local workspace and does not grant read access',()=>{
 const vm=require('node:vm');
 // Evaluate the actual permission policy functions without launching Electron.
 // The installed-app fixture separately proves the real click and native paste.
 const begin=main.indexOf('function clipboardWriteAllowed(');
 const end=main.indexOf("ipcMain.on('omh:chat-checkpoint:read'",begin);
 const handlerBegin=main.indexOf(' windowRef.webContents.session.setPermissionRequestHandler(');
 const handlerEnd=main.indexOf(" windowRef.webContents.on('did-start-navigation'",handlerBegin);
 assert.ok(begin>=0&&end>begin&&handlerBegin>=0&&handlerEnd>handlerBegin);
 const origin='http://127.0.0.1:49152',workspace=origin+'/';
 const callbacks={};
 let currentURL=workspace;
 const frame={url:workspace,parent:null,detached:false};
 const contents={getURL:()=>currentURL,isDestroyed:()=>false,mainFrame:frame,session:{
  setPermissionRequestHandler:fn=>{callbacks.request=fn;},
  setPermissionCheckHandler:fn=>{callbacks.check=fn;}
 }};
 const target={isDestroyed:()=>false,webContents:contents};
 const cameraGrant={unchanged:true};
 const context=vm.createContext({windowRef:target,runtime:{},dashboardURL:origin,quitting:false,
  cameraGrant,cameraAllowed:(wc,url)=>wc===contents&&url===workspace});
 vm.runInContext(main.slice(begin,end)+main.slice(handlerBegin,handlerEnd),context);
 const write='clipboard-sanitized-write';
 const details={isMainFrame:true,requestingUrl:workspace};
 function request(wc=contents,permission=write,info=details){
  let result;
  callbacks.request(wc,permission,allow=>{assert.equal(result,undefined);result=allow;},info);
  assert.equal(typeof result,'boolean');
  return result;
 }
 const check=(wc=contents,permission=write,where=origin,info=details)=>callbacks.check(wc,permission,where,info);
 assert.equal(request(),true);
 assert.equal(check(),true);
 assert.equal(context.cameraGrant,cameraGrant,'Copy must not consume a camera grant');
 // Clipboard reads, broad clipboard access, and every other existing default-deny permission.
 for(const permission of ['clipboard-read','deprecated-sync-clipboard-read','clipboard','notifications','filesystem']){
  assert.equal(request(contents,permission),false);
  assert.equal(check(contents,permission),false);
 }
 // Foreign content, null content, same-origin subframes and wrong requesting URLs.
 for(const wc of [null,{...contents}]){
  assert.equal(request(wc),false);
  assert.equal(check(wc),false);
 }
 for(const info of [
  {...details,isMainFrame:false},
  {...details,requestingUrl:'https://example.invalid/'},
  {...details,requestingUrl:'http://127.0.0.1:49153/'},
  {...details,requestingUrl:workspace+'recovery'},
  {isMainFrame:true},
  {}
 ]){
  assert.equal(request(contents,write,info),false);
  assert.equal(check(contents,write,origin,info),false);
 }
 assert.equal(check(contents,write,'http://127.0.0.1:49153'),false);
 assert.equal(check(contents,write,'https://example.invalid'),false);
 // A stale browser window, detached/subframe document, navigation or stopped runtime cannot write.
 frame.parent={};assert.equal(request(),false);assert.equal(check(),false);frame.parent=null;
 frame.detached=true;assert.equal(request(),false);assert.equal(check(),false);frame.detached=false;
 frame.url=workspace+'other';assert.equal(request(),false);assert.equal(check(),false);frame.url=workspace;
 currentURL=workspace+'other';assert.equal(request(),false);assert.equal(check(),false);currentURL=workspace;
 context.runtime=null;assert.equal(request(),false);assert.equal(check(),false);context.runtime={};
 context.quitting=true;assert.equal(request(),false);assert.equal(check(),false);context.quitting=false;
 context.dashboardURL=undefined;assert.equal(request(),false);assert.equal(check(),false);context.dashboardURL=origin;
 context.windowRef=null;assert.equal(request(),false);assert.equal(check(),false);context.windowRef=target;
 // The pre-existing camera-only path is intact and consumes its own grant.
 assert.equal(request(contents,'media',{...details,mediaTypes:['audio']}),false);
 assert.equal(check(contents,'media',origin,{...details,mediaType:'audio'}),false);
 assert.equal(request(contents,'media',{...details,mediaTypes:['video']}),true);
 assert.equal(context.cameraGrant,null);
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
