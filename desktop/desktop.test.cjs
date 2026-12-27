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
require('./startup-recovery.test.cjs');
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
 assert.match(main,/chatCheckpoint=snapshot;[\s\S]*?accepted=!savingChats\|\|persistChatCheckpoint\(envelope\(snapshot\)\);\s*if\(savingChats\)reportCheckpointPersistence\(accepted\)/);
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

function checkpointHarness(t,decryptString,encryptString){
 const vm=require('node:vm');
 const fs=require('node:fs');
 const profile=fs.mkdtempSync(join(require('node:os').tmpdir(),'omh-checkpoint-'));
 t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));
 const file=join(profile,'chat-checkpoint.v1');
 fs.writeFileSync(file,'fixture ciphertext');
 const messages=[];
 const app={on(){},getPath:()=>profile,requestSingleInstanceLock:()=>false,quit(){},exit(){}};
 const safeStorage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',decryptString,encryptString};
 const handlers=new Map(),listeners=new Map();
 const ipcMain={on(channel,callback){assert.equal(listeners.has(channel),false);listeners.set(channel,callback);},handle(channel,callback){
  assert.equal(handlers.has(channel),false,'duplicate IPC handler: '+channel);
  handlers.set(channel,callback);
 }};
 const context=vm.createContext({
  require:name=>name==='electron'?{app,ipcMain,safeStorage,dialog:{showMessageBox:async()=>{}}}:require(name),
  process,Buffer,console:{error:message=>messages.push(message)},setTimeout:callback=>queueMicrotask(callback)
 });
 vm.runInContext(main,context);
 return {context,file,messages,app,handlers,listeners};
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

// Exercise the actual main-process transaction and disk path on a temporary
// profile. Use a disposable in-process AES key, not an OS account/keyring.
function capacityProfile(t){
 const crypto=require('node:crypto'),key=crypto.randomBytes(32);
 const seal=text=>{
  const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
  const body=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]);
 };
 const unseal=blob=>{
  const cipher=crypto.createDecipheriv('aes-256-gcm',key,blob.subarray(0,12));
  cipher.setAuthTag(blob.subarray(12,28));
  return Buffer.concat([cipher.update(blob.subarray(28)),cipher.final()]).toString('utf8');
 };
 const harness=checkpointHarness(t,unseal,seal);
 const blank=()=>({providerId:'',draft:'',history:[]});
 const snapshot=(count,draft)=>({providerId:'personal:gemini',draft,
  history:Array.from({length:count},(_,n)=>({role:n%2?'assistant':'user',content:'fixture-message-'+n}))});
 const {context,file}=harness;
 const change=(action,id,current)=>context.changeChatPrivacy(action,id,context.privacyState().revision,current);
 const read=()=>JSON.parse(unseal(readFileSync(file)));
 return {context,file,blank,snapshot,change,read,listeners:harness.listeners};
}
test('256→258 never archives a stale checkpoint; new and reopen roundtrip the exact allowed draft and history',async t=>{
 const {context,file,blank,snapshot,change,read}=capacityProfile(t);
 const {canAppendDesktopExchange}=await import('../frontend-next/src/desktopChatCapacity.ts');
 const old=snapshot(256,'old draft'),current=snapshot(256,'latest unsent draft'),tooLong=snapshot(258,'newest unsent draft');
 assert.equal(canAppendDesktopExchange(254),true);
 assert.equal(canAppendDesktopExchange(255),false);
 assert.equal(canAppendDesktopExchange(256),false);
 const first=change('enable',null,old).privacy.activeId;
 assert.ok(!readFileSync(file).includes(Buffer.from('old draft')));
 const fixture=change('new',null,current);
 const second=fixture.privacy.activeId;
 assert.deepEqual(read().archived[0],[first,current]);
 const state=()=>JSON.stringify(context.privacyState());
 const initial=state(),disk=readFileSync(file);
 for(const action of ['new','open','enable','delete']){
  assert.equal(change(action,action==='open'||action==='delete'?first:null,tooLong),null);
  assert.equal(state(),initial);
  assert.deepEqual(readFileSync(file),disk);
 }
 assert.equal(change('open',first,undefined),null);
 assert.ok(change('open',first,blank()));
 assert.deepEqual(read().active,current);
 assert.equal(context.loadChatCheckpoint(),'restored');
 assert.deepEqual(JSON.parse(JSON.stringify(require('node:vm').runInContext('chatCheckpoint',context))),current);
 assert.equal(context.privacyState().activeId,first);
 assert.ok(first!==second);
});
test('failed durable transition or stale revision cannot replace current chat or archive',t=>{
 const {context,file,snapshot,change,read}=capacityProfile(t);
 const begin=snapshot(2,'previous draft'),latest=snapshot(2,'current draft');
 change('enable',null,begin);
 const original=read(),bytes=readFileSync(file);
 assert.equal(context.changeChatPrivacy('new',null,-1,latest),null);
 require('node:vm').runInContext('checkpointBlocked=true',context);
 assert.equal(change('new',null,latest),null);
 assert.deepEqual(readFileSync(file),bytes);
 assert.deepEqual(read(),original);
 require('node:vm').runInContext('checkpointBlocked=false',context);
 assert.ok(change('new',null,latest));
 assert.deepEqual(read().archived[0][1],latest);
});
test('archive full is actionable, never evicts history and still allows open, explicit delete and new',t=>{
 const {context,file,snapshot,change,read}=capacityProfile(t);
 let first=change('enable',null,snapshot(2,'t0')).privacy.activeId;
 for(let n=0;n<24;n++)assert.ok(change('new',null,snapshot(2,'t'+n)));
 const bytes=readFileSync(file),before=context.privacyState().revision;
 assert.equal(change('new',null,snapshot(2,'t24')).error,'archive-full');
 assert.deepEqual(readFileSync(file),bytes);
 assert.equal(context.privacyState().revision,before);
 assert.equal(read().archived.length,24);
 assert.ok(change('open',first,snapshot(2,'t24')).privacy);
 assert.equal(read().active.draft,'t0');
 const remove=read().archived[0][0],newDraft=snapshot(2,'t0 edited');
 assert.ok(change('delete',remove,newDraft).privacy);
 assert.equal(read().archived.length,23);
 assert.deepEqual(read().active,newDraft);
 assert.ok(change('new',null,newDraft).privacy);
 assert.equal(read().archived.length,24);
});
test('reply capacity reserves a complete worst-case reply and editable draft at the character boundary',async t=>{
 const {context,snapshot,change,read}=capacityProfile(t);
 const {canReserveDesktopReply}=await import('../frontend-next/src/desktopChatCapacity.ts');
 const near=snapshot(200,'q'.repeat(200));
 near.history=near.history.map((m)=>({...m,content:'h'.repeat(4999)}));
 const candidate=[...near.history,{role:'user',content:near.draft}];
 assert.equal(canReserveDesktopReply(candidate),false);
 assert.ok(context.validatedChatCheckpoint(near));
 assert.equal(context.validatedChatCheckpoint({...near,draft:'',history:[...candidate,{role:'assistant',content:'okay'}]}),null);
 // Reject near-limit sends without mutating any transcript or draft.
 change('enable',null,near);
 const before=read();
 assert.deepEqual(before.active,near);
 assert.equal(canReserveDesktopReply([{content:'x'.repeat(128001)}]),false);
 const edge=Array.from({length:8},(_,n)=>({role:n%2?'user':'assistant',content:'x'.repeat(121500)}));
 assert.equal(canReserveDesktopReply(edge),true);
 const full={providerId:'personal:gemini',draft:'d'.repeat(8000),history:[...edge,{role:'assistant',content:'r'.repeat(20000)}]};
 assert.ok(context.validatedChatCheckpoint(full));
 edge[0].content+='x';
 assert.equal(canReserveDesktopReply(edge),false);
 assert.equal(context.validatedChatCheckpoint({...full,history:[...edge,full.history.at(-1)]}),null);
 assert.deepEqual(read(),before);
});
test('same-chat privacy actions preserve live attachments; chat changes require pending files to be handled',async()=>{
 const {preservesLiveChat,attachmentTransitionNotice}=await import('../frontend-next/src/desktopChatCapacity.ts');
 assert.equal(preservesLiveChat('enable',null,'active'),true);
 assert.equal(preservesLiveChat('delete','other','active'),true);
 assert.equal(preservesLiveChat('delete','active','active'),false);
 for(const action of ['new','open','retry-restore','disable','delete-all'])assert.equal(preservesLiveChat(action,null,'active'),false);
 assert.match(attachmentTransitionNotice(true,0),/Wait for attachment selection/);
 assert.match(attachmentTransitionNotice(false,1),/Send the draft or remove/);
 assert.equal(attachmentTransitionNotice(false,0),'');
});
test('profile-wide admission and write acknowledgments respect exact encrypted plaintext capacity',t=>{
 const {context,file,snapshot,change,read,listeners}=capacityProfile(t);
 const vm=require('node:vm');
 const write=listeners.get('omh:chat-checkpoint:write'),admit=listeners.get('omh:chat-checkpoint:admit');
 const event=vm.runInContext(`
 dashboardURL='http://127.0.0.1:49152';
 const frame={url:dashboardURL+'/',parent:null,processId:42,routingId:7};
 const contents={mainFrame:frame};
 windowRef={isDestroyed:()=>false,webContents:contents};
 ({sender:contents,senderFrame:frame})
 `,context);
 const call=(fn,data,revision=context.privacyState().revision,ev=event)=>{
  fn(ev,data,revision);return ev.returnValue;
 };
 const archive=snapshot(8,'');
 archive.history=archive.history.map(m=>({...m,content:'a'.repeat(118000)}));
 change('enable',null,archive);
 for(let n=0;n<4;n++)assert.ok(change('new',null,archive).privacy);
 const current=snapshot(3,'');
 current.history=current.history.map(m=>({...m,content:'b'.repeat(70000)}));
 current.history[2].content+='b'.repeat(3993111-Buffer.byteLength(JSON.stringify({...read(),active:current})));
 assert.ok(call(write,current));
 const exact=read();
 assert.equal(Buffer.byteLength(JSON.stringify(exact)),3993111);
 const originalBytes=readFileSync(file);
 const input={...current,history:[...current.history,{role:'user',content:'q'}]};
 assert.equal(call(admit,input),'profile-full');
 assert.equal(call(admit,input,-1),'invalid');
 assert.equal(call(admit,input,context.privacyState().revision,{}),'invalid');
 assert.deepEqual(readFileSync(file),originalBytes,'admission must not write anything');
 const next={...input,history:[...input.history,{role:'assistant',content:'r'.repeat(20000)}]};
 assert.ok(context.validatedChatCheckpoint(next),'per-chat cap remains independently valid');
 assert.ok(Buffer.byteLength(JSON.stringify({...exact,active:next}))>4000000);
 assert.equal(call(write,next),false,'memory-only acceptance is not durable success');
 assert.deepEqual(readFileSync(file),originalBytes,'prior durably saved image must remain intact');
 assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('chatCheckpoint',context))),next,'latest valid memory recovery is preserved');
 const revision=context.privacyState().revision;
 assert.equal(change('new',null,next).error,'profile-full');
 assert.equal(context.privacyState().revision,revision);
 assert.deepEqual(readFileSync(file),originalBytes);
 assert.ok(change('delete',exact.archived[0][0],next).privacy);
 assert.deepEqual(read().active,next);
 const after={...next,history:[...next.history,{role:'user',content:'next'}]};
 assert.equal(call(admit,after),'ok');
 assert.equal(call(write,next),true);
});
