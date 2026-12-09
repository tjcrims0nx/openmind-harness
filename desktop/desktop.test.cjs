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
 assert.match(main,/safeStorage\.encryptString\(JSON\.stringify\(snapshot\)\)/);
 assert.match(main,/safeStorage\.decryptString\(readFileSync\(path\)\)/);
 assert.match(main,/openSync\(temporary,'wx',0o600\)/);
 assert.match(main,/fsyncSync\(fd\);[\s\S]*?renameSync\(temporary,path\)/);
 assert.match(main,/if\(isWorkspaceSender\(event\)\)\{\s*const snapshot=validatedChatCheckpoint\(value\)/);
 assert.match(main,/chatCheckpoint=snapshot;\s*accepted=true;[^\n]*\n\s*reportCheckpointPersistence\(persistChatCheckpoint\(snapshot\)\)/);
 assert.match(main,/event.returnValue=isWorkspaceSender\(event\)\?chatCheckpoint:null/);
 assert.match(main,/checkpointBlocked=true/);
 assert.match(main,/restoreChatCheckpoint\(\);\s*menu\(\)/);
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
