// Actual macOS cooperative stale lifecycle tests with only own child fixtures.
// macOS source mode exercises a whitespace executable alias and script.
// Installed mode uses the exact installed app executable and packaged resources.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {mkdtemp,mkdir,copyFile,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {join,resolve,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
const execute=promisify(execFile);
const mac=process.platform==='darwin';
assert.ok(mac);assert.equal(process.arch,'arm64');
const [installedExe,installedRuntime]=process.argv.slice(2);
const repo=fileURLToPath(new URL('..',import.meta.url));
assert.ok((mac&&!installedExe&&!installedRuntime)||(isAbsolute(installedExe)&&isAbsolute(installedRuntime)));
const runtime=installedRuntime||repo;
const {EvidenceMcpClient,evidenceOwnerId,EVIDENCE_OWNER_ARG,evidenceChildEnvironment,EVIDENCE_TOOLS}=
 await import(pathToFileURL(join(runtime,'modules','omjb-lifecycle.mjs')).href);
const {connectSupervisedBridge}=await import(pathToFileURL(join(runtime,'desktop','bridge-sdk','dist','bridge.mjs')).href);
const {prepareOwnerLease,ownerLeaseEnvironment,waitOwnerLeaseReady}=await import(pathToFileURL(join(runtime,'modules','omjb-owner-control.mjs')).href);
const helper=join(runtime,'modules','bin','omh-verify-owned-process');
const root=await mkdtemp(join(tmpdir(),'omh-owned fixture-'));
const children=[];const clients=[];const dashboards=[];
let exe=installedExe,server=join(runtime,'plugins','omjb-mcp','server.mjs');
const prior=process.env.ELECTRON_RUN_AS_NODE;
function ping(child){
 return new Promise((resolve,reject)=>{
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const finish=(error)=>{
   clearTimeout(timer); lines.close(); child.off('exit',early);
   if(error)reject(error);else resolve();
  };
  const early=(code,signal)=>finish(Error('Synthetic server exited before ping (code='+String(code)+', signal='+String(signal)+')'));
  const timer=setTimeout(()=>finish(Error('Synthetic server ping timed out')),5000);
  child.once('exit',early);
  lines.once('line',line=>{
   try{const msg=JSON.parse(line);assert.equal(msg.id,1);assert.deepEqual(msg.result,{});finish();}
   catch{finish(Error('Synthetic server ping failed'));}
  });
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
 });
}
async function inspect(child,marker,expected=server){
 try{
  const r=await execute(helper,[String(child.pid),exe,expected,marker],{timeout:3000,maxBuffer:64});
  assert.equal(r.stdout,'');assert.equal(r.stderr,'');return 0;
 }catch(e){
  assert.ok(e.code===1||e.code===2,'Unexpected native matcher failure');
  assert.equal(e.stdout,'');assert.equal(e.stderr,'');return e.code;
 }
}
async function start(marker,db,extra=[],lease=null){
 const c=spawn(exe,[server,...(marker?[marker]:[]),...extra],{stdio:['pipe','pipe','ignore'],
  env:{...evidenceChildEnvironment(process.env,{OMJB_DB_PATH:db}),...(lease?ownerLeaseEnvironment(lease):{})}});
 children.push(c);
 await once(c,'spawn');if(lease)assert.equal((await waitOwnerLeaseReady(lease)).pid,c.pid);await ping(c);return c;
}
async function ensureExited(child){
 for(let i=0;i<100;i++){
  if(child.exitCode!==null||child.signalCode!==null)return;
  await delay(30);
 }
 throw Error('Expected owned fixture to exit');
}
try{
 if(installedExe){
  assert.ok(exe.includes(' '),'Installed executable must exercise real whitespace path');
  if(mac)assert.ok(server.includes(' '),'Mounted Mac bundle must exercise real whitespace script path');
  process.env.ELECTRON_RUN_AS_NODE='1';
 }else{
  delete process.env.ELECTRON_RUN_AS_NODE;
  exe=join(root,'fixture node executable');await symlink(process.execPath,exe);
  server=join(root,'fixture script directory','plugins','omjb-mcp','server.mjs');
  const dir=resolve(server,'..');await mkdir(dir,{recursive:true});
  await copyFile(join(repo,'plugins','omjb-mcp','server.mjs'),server);
  await copyFile(join(repo,'plugins','omjb-mcp','query.py'),join(dir,'query.py'));
  const moduleDir=join(root,'fixture script directory','modules');await mkdir(moduleDir);
  await copyFile(join(repo,'modules','omjb-owner-control.mjs'),join(moduleDir,'omjb-owner-control.mjs'));
 }
 const profile=join(root,'profile A'),configPath=join(profile,'evidence.json');
 const db=join(profile,'evidence.db'),pidFile=join(profile,'omh-evidence-mcp.pid');
 await mkdir(profile);await writeFile(db,'');
 await writeFile(configPath,JSON.stringify({mcp:{'omjb-evidence':{type:'local',
  command:[exe,server],enabled:true,environment:{OMJB_DB_PATH:db}}}}));
 const owner=evidenceOwnerId(configPath), marker=EVIDENCE_OWNER_ARG+'='+owner;
 const wrongMarker=EVIDENCE_OWNER_ARG+'='+evidenceOwnerId(join(root,'profile B','evidence.json'));
 const legacy=await start(marker,db),markerless=await start(null,db),other=await start(wrongMarker,db),extra=await start(marker,db,['extra']);
 if(mac){
  assert.equal(await inspect(legacy,marker),0,'Exact owned fixture must be recognized');
  assert.equal(await inspect(legacy,wrongMarker),1);
  assert.equal(await inspect(markerless,marker),2);
  assert.equal(await inspect(other,marker),1);
  assert.equal(await inspect(extra,marker),1);
  assert.equal(await inspect(legacy,marker,join(root,'other','plugins','omjb-mcp','server.mjs')),1);
 }
 const c=new EvidenceMcpClient({configPath,pidFile,pingIntervalMs:60000,rpcTimeoutMs:5000,
  maxRestarts:0,baseDelayMs:50,maxDelayMs:50,logger:{error(){}},bridgeFactory:connectSupervisedBridge});
 clients.push(c);
 // A recorded profile-A PID that is really profile B, or carries extra argv,
 // must never be stopped. Exercise the real lifecycle on both platforms.
 for(const foreign of [other,extra]){
  await writeFile(pidFile,foreign.pid+'\n'+owner+'\n');
  const first=await c.start();assert.equal(first.connected,true);assert.deepEqual([...first.tools].sort(),[...EVIDENCE_TOOLS].sort());
  assert.notEqual(first.pid,foreign.pid);assert.equal(foreign.exitCode,null);assert.equal(foreign.signalCode,null);
  await c.stop();
 }
 // A positively identified legacy process has no authenticated lease. It
 // must remain alive and its record must survive, with no duplicate launch.
 await writeFile(pidFile,legacy.pid+'\n'+owner+'\n');
 const blocked=await c.start();assert.equal(blocked.state,'failed');assert.equal(blocked.connected,false);assert.equal(blocked.pid,null);
 assert.match(blocked.lastError,/Could not verify or stop the recorded evidence server/);
 assert.equal(legacy.exitCode,null);assert.equal(legacy.signalCode,null);
 await c.stop();assert.equal((await readFile(pidFile,'utf8')).trim(),legacy.pid+'\n'+owner);
 // Close the actual legacy fixture via its own stdin. The dead record clears.
 legacy.stdin.end();await ensureExited(legacy);
 assert.equal((await c.start()).connected,true);await c.stop();
 // Markerless legacy exact executable+script is ambiguous, also fail closed.
 await writeFile(pidFile,String(markerless.pid));
 const unknown=await c.start();assert.equal(unknown.state,'failed');assert.equal(unknown.pid,null);
 assert.equal(markerless.exitCode,null);await c.stop();assert.equal(await readFile(pidFile,'utf8'),String(markerless.pid));
 markerless.stdin.end();await ensureExited(markerless);
 assert.equal((await c.start()).connected,true);await c.stop();
 // Enrolled exact own process exits itself through the private control proof.
 const lease=await prepareOwnerLease(pidFile,owner);
 const owned=await start(marker,db,[],lease);
 assert.equal(await inspect(owned,marker),0);
 await writeFile(pidFile,owned.pid+'\n'+owner+'\n');
 const second=await c.start();assert.equal(second.connected,true);assert.notEqual(second.pid,owned.pid);
 await ensureExited(owned);assert.equal(owned.exitCode,0);assert.equal(owned.signalCode,null);
 assert.equal(other.exitCode,null);assert.equal(other.signalCode,null);
 assert.equal(extra.exitCode,null);assert.equal(extra.signalCode,null);
 assert.equal(Number((await readFile(pidFile,'utf8')).split('\n')[0]),second.pid);
 await c.stop();
 // A real dashboard must not acknowledge a drained shutdown while an
 // exact legacy evidence process remains unverified and alive.
 const cfgRoot=join(root,'dashboard-conflict-config'),cfgDir=join(cfgRoot,'openmind-harness');
 await mkdir(cfgDir,{recursive:true});const dashCfg=join(cfgDir,'evidence.json'),dashPid=join(cfgDir,'omh-evidence-mcp.pid');
 const dashOwner=evidenceOwnerId(dashCfg),dashMarker=EVIDENCE_OWNER_ARG+'='+dashOwner;
 await writeFile(dashCfg,JSON.stringify({mcp:{'omjb-evidence':{type:'local',command:[exe,server],enabled:true,environment:{OMJB_DB_PATH:db}}}}));
 const unresolved=await start(dashMarker,db);
 await writeFile(dashPid,unresolved.pid+'\n'+dashOwner+'\n',{mode:0o600});
 const dashboard=spawn(exe,[join(runtime,'scripts','omh-dashboard.mjs')],{
  stdio:['ignore','pipe','pipe','ipc'],env:{...evidenceChildEnvironment(process.env),XDG_CONFIG_HOME:cfgRoot,OMH_WORKSPACE:root,OMH_STATE_DIR:join(root,'dashboard-conflict-state'),OMH_DASHBOARD_PORT:'0'}});
 dashboards.push(dashboard);const finished=once(dashboard,'exit');let ack=false,err='';
 dashboard.on('message',m=>{if(m?.type==='omh-shutdown-complete')ack=true;});
 dashboard.stderr.on('data',b=>{err=(err+String(b)).slice(-8192);});
 await Promise.race([new Promise((resolve,reject)=>{
  let output='';dashboard.stdout.on('data',b=>{output=(output+String(b)).slice(-8192);if(output.includes('OpenMind Harness dashboard at http://127.0.0.1:'))resolve();});
  dashboard.once('exit',()=>reject(Error('Owned dashboard fixture exited before readiness')));
  dashboard.once('error',reject);
 }),delay(15000,undefined,{ref:false}).then(()=>{throw Error('Owned dashboard fixture readiness timed out');})]);
 dashboard.send({type:'omh-shutdown'});
 assert.deepEqual(await Promise.race([finished,delay(15000,undefined,{ref:false}).then(()=>{throw Error('Owned dashboard fixture shutdown timed out');})]),[1,null]);
 assert.equal(ack,false);assert.match(err,/shutdown failed/);assert.equal(unresolved.exitCode,null);assert.equal(unresolved.signalCode,null);
 assert.equal(await readFile(dashPid,'utf8'),unresolved.pid+'\n'+dashOwner+'\n');
 unresolved.stdin.end();await ensureExited(unresolved);
 console.log('PASS: '+process.platform+' exact argv/owner match, whitespace paths, non-matching fixtures preserved, legacy live conflict preserved, authenticated voluntary stale exit, and no false dashboard-shutdown acknowledgement ('+(installedExe?'installed binary':'source')+').');
}finally{
 for(const dashboard of dashboards){
  if(dashboard.exitCode===null&&dashboard.signalCode===null&&dashboard.connected)dashboard.disconnect();
  await ensureExited(dashboard).catch(()=>{});
 }
 for(const c of clients)await c.stop().catch(()=>{});
 for(const child of children){
  if(child.exitCode===null&&child.signalCode===null)child.stdin.end();
  await ensureExited(child).catch(()=>{});
 }
 if(prior===undefined)delete process.env.ELECTRON_RUN_AS_NODE;else process.env.ELECTRON_RUN_AS_NODE=prior;
 await rm(root,{recursive:true,force:true});
}
