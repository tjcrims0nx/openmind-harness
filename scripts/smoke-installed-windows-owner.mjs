// Actual Windows installed stale lifecycle tests with only own child fixtures.
// Use the exact installed app executable and packaged read-only evidence runtime.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
const [installedExe,installedRuntime]=process.argv.slice(2);
assert.ok(typeof installedExe==='string'&&typeof installedRuntime==='string'&&isAbsolute(installedExe)&&isAbsolute(installedRuntime));
const runtime=installedRuntime;
const {EvidenceMcpClient,evidenceOwnerId,EVIDENCE_OWNER_ARG,evidenceChildEnvironment,EVIDENCE_TOOLS}=
 await import(pathToFileURL(join(runtime,'modules','omjb-lifecycle.mjs')).href);
const {connectSupervisedBridge}=await import(pathToFileURL(join(runtime,'desktop','bridge-sdk','dist','bridge.mjs')).href);
const root=await mkdtemp(join(tmpdir(),'omh-owned fixture-'));
const children=[];const clients=[];
const exe=installedExe,server=join(runtime,'plugins','omjb-mcp','server.mjs');
const prior=process.env.ELECTRON_RUN_AS_NODE;
function ping(child){
 return new Promise((resolve,reject)=>{
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const finish=(error)=>{
   clearTimeout(timer); lines.close(); child.off('exit',early);
   if(error)reject(error);else resolve();
  };
  const early=()=>finish(Error('Synthetic server exited before ping'));
  const timer=setTimeout(()=>finish(Error('Synthetic server ping timed out')),5000);
  child.once('exit',early);
  lines.once('line',line=>{
   try{const msg=JSON.parse(line);assert.equal(msg.id,1);assert.deepEqual(msg.result,{});finish();}
   catch{finish(Error('Synthetic server ping failed'));}
  });
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
 });
}
async function start(marker,db,extra=[]){
 const c=spawn(exe,[server,marker,...extra],{stdio:['pipe','pipe','ignore'],
  env:evidenceChildEnvironment(process.env,{OMJB_DB_PATH:db})});
 children.push(c);
 await once(c,'spawn');await ping(c);return c;
}
async function ensureExited(child){
 for(let i=0;i<100;i++){
  if(child.exitCode!==null||child.signalCode!==null)return;
  await delay(30);
 }
 throw Error('Expected owned fixture to exit');
}
try{
 assert.ok(exe.includes(' '),'Installed executable must exercise real whitespace path');
 process.env.ELECTRON_RUN_AS_NODE='1';
 const profile=join(root,'profile A'),configPath=join(profile,'evidence.json');
 const db=join(profile,'evidence.db'),pidFile=join(profile,'omh-evidence-mcp.pid');
 await mkdir(profile);await writeFile(db,'');
 await writeFile(configPath,JSON.stringify({mcp:{'omjb-evidence':{type:'local',
  command:[exe,server],enabled:true,environment:{OMJB_DB_PATH:db}}}}));
 const owner=evidenceOwnerId(configPath), marker=EVIDENCE_OWNER_ARG+'='+owner;
 const wrongMarker=EVIDENCE_OWNER_ARG+'='+evidenceOwnerId(join(root,'profile B','evidence.json'));
 const owned=await start(marker,db),other=await start(wrongMarker,db),extra=await start(marker,db,['extra']);
 const c=new EvidenceMcpClient({configPath,pidFile,pingIntervalMs:60000,rpcTimeoutMs:5000,
  maxRestarts:1,baseDelayMs:50,maxDelayMs:50,logger:{error(){}},bridgeFactory:connectSupervisedBridge});
 clients.push(c);
 // A recorded profile-A PID that is really profile B, or carries extra argv,
 // must never be stopped. Exercise the installed Windows lifecycle.
 for(const foreign of [other,extra]){
  await writeFile(pidFile,foreign.pid+'\n'+owner+'\n');
  const first=await c.start();assert.equal(first.connected,true);assert.deepEqual([...first.tools].sort(),[...EVIDENCE_TOOLS].sort());
  assert.notEqual(first.pid,foreign.pid);assert.equal(foreign.exitCode,null);assert.equal(foreign.signalCode,null);
  await c.stop();
 }
 // Reap the positively identified same-profile stale process before spawning.
 await writeFile(pidFile,owned.pid+'\n'+owner+'\n');
 const second=await c.start();assert.equal(second.connected,true);assert.notEqual(second.pid,owned.pid);
 await ensureExited(owned);
 assert.equal(other.exitCode,null);assert.equal(other.signalCode,null);
 assert.equal(extra.exitCode,null);assert.equal(extra.signalCode,null);
 assert.equal(Number((await readFile(pidFile,'utf8')).split('\n')[0]),second.pid);
 await c.stop();
 console.log('PASS: Windows installed exact argv/owner match, whitespace path, non-matching fixtures preserved, and genuine stale lifecycle recovery.');
}finally{
 for(const c of clients)await c.stop().catch(()=>{});
 for(const child of children){
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  await ensureExited(child).catch(()=>{});
 }
 if(prior===undefined)delete process.env.ELECTRON_RUN_AS_NODE;else process.env.ELECTRON_RUN_AS_NODE=prior;
 await rm(root,{recursive:true,force:true});
}
