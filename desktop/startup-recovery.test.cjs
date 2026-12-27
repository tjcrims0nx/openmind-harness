'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'main.cjs'),'utf8');
const url='http://127.0.0.1:32109';
const readyLine='OpenMind Harness dashboard at '+url;

// Drive the normal Electron entry point, menu and lifecycle handlers. Fake all
// Electron, process, clock and filesystem boundaries; no network, app or child.
async function boot({missing=false}={}){
 const child=Object.assign(new EventEmitter(),{
  exitCode:null,signalCode:null,connected:true,stdout:{},stderr:new EventEmitter(),
 });
 const out=Object.assign(new EventEmitter(),{close:()=>{}});
 const dialogs=[],windows=[],spawned=[],timers=[],shutdown=[],appExits=[],ipc=new EventEmitter();
 const app=Object.assign(new EventEmitter(),{
  isPackaged:true,requestSingleInstanceLock:()=>true,whenReady:()=>Promise.resolve(),
  setAppUserModelId:()=>{},getPath:()=>'/profile',exit:n=>appExits.push(n),quit:()=>appExits.push(0),
 });
 class Window extends EventEmitter{
  constructor(){super();windows.push(this);this.urls=[];this.closed=false;
   this.webContents=Object.assign(new EventEmitter(),{
    getURL:()=>this.urls.at(-1),setWindowOpenHandler:()=>{},
    session:{setPermissionCheckHandler:()=>{},setPermissionRequestHandler:()=>{}},
   });
  }
  static getAllWindows(){return windows.filter(w=>!w.closed);}
  isDestroyed(){return this.closed;}
  loadURL(u){this.urls.push(u);return Promise.resolve();}
  close(){this.closed=true;this.emit('closed');}
 }
 let menu;
 const Menu={setApplicationMenu:m=>{menu=m;},getApplicationMenu:()=>menu,
  buildFromTemplate:template=>({getMenuItemById:id=>template.flatMap(x=>x.submenu).find(x=>x.id===id)})};
 ipc.handle=()=>{};
 const modules={electron:{app,Menu,BrowserWindow:Window,ipcMain:ipc,
   dialog:{showMessageBox:async(_w,d)=>{dialogs.push(d);}}},
  'node:child_process':{spawn:(...args)=>{spawned.push(args);return child;}},
  'node:readline':{createInterface:()=>out},
  'node:fs':{existsSync:()=>!missing,mkdirSync:()=>{},
   lstatSync:()=>{throw Object.assign(Error('missing'),{code:'ENOENT'});}},
  'node:fs/promises':{},'node:crypto':{randomUUID:()=> '00000000-0000-4000-8000-000000000000'},
  'node:path':require('node:path'),'node:url':require('node:url'),
  './python-audit.cjs':{},'./python-execution.cjs':{},'./python-wasi-runtime.cjs':{},
 };
 child.send=(msg,cb)=>{shutdown.push(msg.type);cb();};
 const setTimer=(fn,delay)=>{const h={fn,delay,active:true,unref:()=>h};timers.push(h);return h;};
 vm.runInNewContext(source,{require:k=>{assert.ok(Object.hasOwn(modules,k),'unexpected import '+k);return modules[k];},
  __dirname:'/packaged/desktop',process:{env:{},platform:'darwin',execPath:'/app',resourcesPath:'/resources'},
  console:{info:()=>{},error:()=>{}},setImmediate,setTimeout:setTimer,clearTimeout:h=>{if(h)h.active=false;},
 },{filename:'desktop/main.cjs'});
 await new Promise(setImmediate);
 assert.equal(appExits.length,0,'main entry point should reach normal startup');
 const fire=()=>{const h=timers.find(x=>x.active&&x.delay===60000);assert.ok(h,'expected production readiness deadline');h.active=false;h.fn();};
 return {app,child,windows,dialogs,out,spawned,timers,shutdown,appExits,ipc,fire,
  menu:id=>menu.getMenuItemById(id),last:()=>windows.at(-1),ready:()=>out.emit('line',readyLine)};
}
function unavailable(f){
 assert.match(decodeURIComponent(f.last().urls.at(-1)),/<h1>Local runtime unavailable<\/h1>/);
 assert.match(decodeURIComponent(f.last().urls.at(-1)),/Quit.*reopen/);
 for(const id of ['open-workspace','retry-openui'])assert.equal(f.menu(id).enabled,false);
 const prev=f.last().urls.length;f.menu('retry-openui').click();
 assert.equal(f.last().urls.length,prev,'a disabled retry cannot reconnect');
}
test('early child exit leaves an actionable page, disables retry, and does not respawn',async()=>{
 const f=await boot();f.child.emit('exit',1,null);
 unavailable(f);assert.equal(f.dialogs.length,1);
 assert.match(f.dialogs[0].detail,/Quit.*reopen/);assert.doesNotMatch(f.dialogs[0].detail,/Retry OpenUI/);
 assert.equal(f.timers.filter(t=>t.active).length,0);
 f.ready();unavailable(f);
 f.last().close();f.app.emit('activate');unavailable(f);assert.equal(f.spawned.length,1);
});
test('missing bundled entry shows runtime recovery without spawning',async()=>{
 const f=await boot({missing:true});unavailable(f);
 assert.equal(f.spawned.length,0);assert.match(f.dialogs[0].message,/missing/);
});
test('child spawn error followed by exit reports only one failure',async()=>{
 const f=await boot();f.child.emit('error',Error('fixture'));f.child.emit('exit',1,null);
 unavailable(f);assert.equal(f.dialogs.length,1);
});
test('timeout disowns late readiness for trust but retains child for graceful quit',async()=>{
 const f=await boot();assert.match(decodeURIComponent(f.last().urls.at(-1)),/Starting local workspace/);
 for(const line of ['OpenMind Harness dashboard at http://127.0.0.1:0','OpenMind Harness dashboard at http://127.0.0.1:99999','unrelated output'])
  f.out.emit('line',line);
 f.fire();unavailable(f);assert.match(f.dialogs[0].message,/60 seconds/);
 f.ready();unavailable(f);assert.ok(!f.last().urls.includes(url));
 f.app.emit('before-quit',{preventDefault:()=>{}});
 assert.deepEqual(f.shutdown,['omh-shutdown']);
 f.child.emit('message',{type:'omh-shutdown-complete'});f.child.emit('exit',0,null);
 await new Promise(setImmediate);assert.deepEqual(f.appExits,[0]);
 assert.equal(f.dialogs.length,1);assert.equal(f.spawned.length,1);
});
test('valid readiness permits renderer retry; later exit revokes workspace trust',async()=>{
 const f=await boot();f.ready();assert.equal(f.last().urls.at(-1),url);
 assert.equal(f.menu('retry-openui').enabled,true);assert.equal(f.menu('open-workspace').enabled,true);
 assert.equal(f.timers.filter(t=>t.active).length,0);
 f.last().webContents.emit('did-fail-load',{},-105,'fixture',url,true);
 assert.match(decodeURIComponent(f.last().urls.at(-1)),/Use File → Retry OpenUI/);
 f.menu('retry-openui').click();assert.equal(f.last().urls.at(-1),url);
 f.child.emit('exit',1,null);unavailable(f);assert.equal(f.dialogs.length,0);
 const frame={parent:null,processId:1,routingId:2,url:url+'/'};
 const target=f.last().webContents;target.mainFrame=frame;
 const event={sender:target,senderFrame:frame};f.ipc.emit('omh:chat-checkpoint:write',event,{},0);
 assert.equal(event.returnValue,false);assert.equal(f.spawned.length,1);
});
test('deadline cannot interrupt intentional quit before readiness',async()=>{
 const f=await boot();f.app.emit('before-quit',{preventDefault:()=>{}});f.fire();f.ready();
 assert.equal(f.dialogs.length,0);assert.ok(!f.last().urls.includes(url));
 assert.deepEqual(f.shutdown,['omh-shutdown']);
});
