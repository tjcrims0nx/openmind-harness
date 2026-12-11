'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {join}=require('node:path');
const root=join(__dirname,'..');
const main=readFileSync(join(__dirname,'main.cjs'),'utf8');
const config=require('./package.json');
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
 assert.match(main,/const ciphertext=readFileSync\(path\);[\s\S]*?await readCheckpointPlaintext\(ciphertext\)/);
 assert.match(main,/openSync\(temporary,'wx',0o600\)/);
 assert.match(main,/fsyncSync\(fd\);[\s\S]*?renameSync\(temporary,path\)/);
 assert.match(main,/if\(isWorkspaceSender\(event\)\)\{\s*const snapshot=validatedChatCheckpoint\(value\)/);
 assert.match(main,/chatCheckpoint=snapshot;\s*accepted=true;[^\n]*\n\s*if\(savingChats\)reportCheckpointPersistence\(persistChatCheckpoint\(envelope\(snapshot\)\)\)/);
 assert.match(main,/event.returnValue=isWorkspaceSender\(event\)\?chatCheckpoint:null/);
 assert.match(main,/checkpointBlocked=true/);
 assert.match(main,/await restoreChatCheckpoint\(\);\s*if\(quitting\)return;\s*menu\(\)/);
});

function checkpointRestoreHarness(platform,decrypt,available=()=>true){
 const vm=require('node:vm');
 const source=main.slice(main.indexOf('async function readCheckpointPlaintext'),main.indexOf('function persistChatCheckpoint'));
 const operations={delays:[],warnings:[],decryptCalls:0};
 const context={Buffer,Map,process:{platform},checkpointBlocked:false,savingChats:false,chatCheckpoint:null,
  checkpointPath:()=>'/test-checkpoint',lstatSync:()=>({isFile:()=>true,nlink:1,size:10}),readFileSync:()=>Buffer.from('ciphertext'),
  checkpointEncryptionAvailable:available,validatedChatCheckpoint:snapshot=>snapshot?.history? snapshot:null,
  safeStorage:{decryptString:buffer=>{assert.equal(buffer.toString(),'ciphertext');return decrypt(++operations.decryptCalls);}},
  setTimeout:(done,delay)=>{operations.delays.push(delay);queueMicrotask(done);},
  console:{error:value=>operations.warnings.push(value)}};
 vm.createContext(context);
 vm.runInContext(source,context);
 return {context,operations};
}
const validCheckpoint=JSON.stringify({version:2,consent:true,activeId:'a'.repeat(36),active:{draft:'restored',history:[]},archived:[]});
test('cold Windows restore tolerates transient secure-storage and decrypt errors before opening the UI',async()=>{
 let availability=0;
 const {context,operations}=checkpointRestoreHarness('win32',attempt=>{
  if(attempt===1)throw Error('synthetic key service error');
  return validCheckpoint;
 },()=>++availability>1);
 await context.restoreChatCheckpoint();
 assert.deepEqual(operations,{delays:[100,250],warnings:[],decryptCalls:2});
 assert.equal(context.checkpointBlocked,false);
 assert.equal(context.savingChats,true);
 assert.equal(context.chatCheckpoint.draft,'restored');
});
test('unreadable Windows checkpoints fail closed after a bounded retry and log only the stage',async()=>{
 const {context,operations}=checkpointRestoreHarness('win32',()=>{throw Error('secret synthetic detail');});
 await context.restoreChatCheckpoint();
 assert.equal(operations.decryptCalls,4);
 assert.deepEqual(operations.delays,[100,250,500]);
 assert.deepEqual(operations.warnings,['OMH checkpoint restore failed (decrypt); existing file preserved']);
 assert.equal(context.checkpointBlocked,true);
 assert.equal(context.savingChats,false);
 assert.equal(context.chatCheckpoint,null);
});
test('malformed envelopes are not retried, and Linux never decrypts without secure storage',async()=>{
 const invalid=checkpointRestoreHarness('win32',()=>'{');
 await invalid.context.restoreChatCheckpoint();
 assert.equal(invalid.operations.decryptCalls,1);
 assert.deepEqual(invalid.operations.delays,[]);
 assert.match(invalid.operations.warnings[0],/\(envelope\)/);
 assert.equal(invalid.context.checkpointBlocked,true);
 const insecure=checkpointRestoreHarness('linux',()=>validCheckpoint,()=>false);
 await insecure.context.restoreChatCheckpoint();
 assert.equal(insecure.operations.decryptCalls,0);
 assert.deepEqual(insecure.operations.delays,[]);
 assert.match(insecure.operations.warnings[0],/\(secure-storage\)/);
 assert.equal(insecure.context.savingChats,false);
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
