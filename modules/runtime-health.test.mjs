import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readHeartbeat,writeHeartbeat,clearHeartbeat} from './runtime-health.mjs';

const dir=async(fn)=>{const d=await mkdtemp(join(tmpdir(),'omh-health-'));try{return await fn(d);}finally{await rm(d,{recursive:true,force:true});}};
test('worker health rejects absent, stale, malformed and future heartbeat values',()=>dir(async d=>{
 const file=join(d,'heartbeat.json');
 assert.equal((await readHeartbeat(file)).online,false);
 await writeHeartbeat(file,{pid:123,at:1000});
 assert.equal((await readHeartbeat(file,{now:25000,staleMs:2000})).reason,'stale-heartbeat');
 await writeHeartbeat(file,{pid:123,at:30000});
 assert.equal((await readHeartbeat(file,{now:20000,staleMs:2000})).reason,'stale-heartbeat');
 await writeHeartbeat(file,{pid:123,at:20000});
 assert.equal((await readHeartbeat(file,{now:21000,staleMs:2000})).online,true);
 await writeFile(file,'{broken');
 assert.equal((await readHeartbeat(file)).reason,'status-unavailable');
 await clearHeartbeat(file);
 assert.equal((await readHeartbeat(file)).reason,'worker-not-started');
}));
test('daemon interrupts a long idle tick and releases its heartbeat and lock', {skip: process.platform === 'win32'}, ()=>dir(async d=>{
 const state=join(d,'state');
 const child=spawn(process.execPath,[fileURLToPath(new URL('../scripts/omh-daemon.mjs',import.meta.url))],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:['ignore','ignore','pipe']
 });
 let stderr='';
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exit=new Promise(resolve=>child.once('close',resolve));
 try{
  let online=false;
  for(let i=0;i<80;i++){
   if(child.exitCode!==null)throw Error('Daemon exited prematurely: '+stderr);
   online=(await readHeartbeat(join(state,'daemon-health.json'))).online;
   if(online)break;
   await delay(100);
  }
  assert.equal(online,true,stderr);
  // The worker has finished its first scheduler pass by the time the
  // second heartbeat appears. It is now waiting on its one-minute tick.
  const first = await readHeartbeat(join(state,'daemon-health.json'));
  let second;
  for(let i=0;i<50;i++){
   second=await readHeartbeat(join(state,'daemon-health.json'));
   if(second.lastSeen!==first.lastSeen)break;
   await delay(100);
  }
  assert.notEqual(second.lastSeen,first.lastSeen);
  child.kill('SIGTERM');
  const deadline = new AbortController();
  const code = await Promise.race([
   exit,
   delay(3000, undefined, {signal: deadline.signal}).then(()=>{throw Error('Daemon shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0,stderr);
  assert.equal((await readHeartbeat(join(state,'daemon-health.json'))).online,false);
  await assert.rejects(readFile(join(state,'daemon.lock')),{code:'ENOENT'});
 }finally{
  if(child.exitCode===null)child.kill('SIGKILL');
  await exit;
 }
}));

const daemonPath=fileURLToPath(new URL('../scripts/omh-daemon.mjs',import.meta.url));
test('daemon shuts down gracefully and releases its heartbeat and lock', ()=>dir(async d=>{
 const state=join(d,'state');
 // SIGINT is the graceful shutdown signal on POSIX. On Windows a console
 // signal sent to a detached worker terminates it instead of invoking its
 // handler, so the shutdown is requested over an IPC channel there.
 const useIpc=process.platform==='win32';
 const child=spawn(process.execPath,[daemonPath],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:useIpc?['ignore','ignore','pipe','ipc']:['ignore','ignore','pipe'],
  detached:true,windowsHide:true
 });
 let stderr='';
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exit=new Promise(resolve=>child.once('close',resolve));
 try{
  let online=false;
  for(let i=0;i<80;i++){
   if(child.exitCode!==null)throw Error('Daemon exited prematurely: '+stderr);
   online=(await readHeartbeat(join(state,'daemon-health.json'))).online;
   if(online)break;
   await delay(100);
  }
  assert.equal(online,true,stderr);
  // The worker has finished its first scheduler pass by the time the
  // second heartbeat appears. It is now waiting on its one-minute tick.
  const first = await readHeartbeat(join(state,'daemon-health.json'));
  let second;
  for(let i=0;i<50;i++){
   second=await readHeartbeat(join(state,'daemon-health.json'));
   if(second.lastSeen!==first.lastSeen)break;
   await delay(100);
  }
  assert.notEqual(second.lastSeen,first.lastSeen);
  if(useIpc)child.send({type:'omh-shutdown'});
  else child.kill('SIGINT');
  const deadline = new AbortController();
  const code = await Promise.race([
   exit,
   delay(5000, undefined, {signal: deadline.signal}).then(()=>{throw Error('Daemon shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0,stderr);
  assert.equal((await readHeartbeat(join(state,'daemon-health.json'))).online,false);
  await assert.rejects(readFile(join(state,'daemon.lock')),{code:'ENOENT'});
 }finally{
  if(child.exitCode===null)child.kill('SIGKILL');
  await exit;
 }
}));

test('a replacement worker starts and publishes its own heartbeat after a clean shutdown', ()=>dir(async d=>{
 const state=join(d,'state');
 const heartbeatFile=join(state,'daemon-health.json');
 const lockFile=join(state,'daemon.lock');
 // SIGTERM is the graceful shutdown signal on POSIX; on Windows the
 // shutdown is requested over an IPC channel (see the test above).
 const useIpc=process.platform==='win32';
 const spawnWorker=()=>{
  const child=spawn(process.execPath,[daemonPath],{
   cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
   stdio:useIpc?['ignore','ignore','pipe','ipc']:['ignore','ignore','pipe'],
   detached:true,windowsHide:true
  });
  let stderr='';
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  return {child,exit:new Promise(resolve=>child.once('close',resolve)),stderr:()=>stderr};
 };
 // Wait until the worker is online and in its idle tick (second heartbeat).
 const waitForIdle=async()=>{
  let first;
  for(let i=0;i<80;i++){
   const hb=await readHeartbeat(heartbeatFile);
   if(hb.online){first=hb;break;}
   await delay(100);
  }
  if(!first)throw Error('worker heartbeat never came online');
  for(let i=0;i<50;i++){
   const hb=await readHeartbeat(heartbeatFile);
   if(hb.online&&hb.lastSeen!==first.lastSeen)return hb;
   await delay(100);
  }
  throw Error('worker never reached its idle tick');
 };
 const shutdown=async worker=>{
  if(useIpc)worker.child.send({type:'omh-shutdown'});
  else worker.child.kill('SIGTERM');
  const deadline=new AbortController();
  const code=await Promise.race([
   worker.exit,
   delay(5000,undefined,{signal:deadline.signal}).then(()=>{throw Error('worker shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0,worker.stderr());
 };
 const first=spawnWorker();
 try{
  const hb1=await waitForIdle();
  assert.equal(hb1.pid,first.child.pid);
  await shutdown(first);
  assert.equal((await readHeartbeat(heartbeatFile)).online,false);
  await assert.rejects(readFile(lockFile),{code:'ENOENT'});
  const second=spawnWorker();
  try{
   const hb2=await waitForIdle();
   assert.equal(hb2.pid,second.child.pid);
   assert.notEqual(hb2.pid,hb1.pid);
   const lock=JSON.parse(await readFile(lockFile,'utf8'));
   assert.equal(lock.pid,second.child.pid);
   await shutdown(second);
   assert.equal((await readHeartbeat(heartbeatFile)).online,false);
   await assert.rejects(readFile(lockFile),{code:'ENOENT'});
  }finally{
   if(second.child.exitCode===null)second.child.kill('SIGKILL');
   await second.exit;
  }
  // No orphaned processes: both workers exited and their pids are gone.
  if(process.platform!=='win32'){
   for(const worker of [first,second]){
    assert.throws(()=>process.kill(worker.child.pid,0),{code:'ESRCH'});
   }
  }
 }finally{
  if(first.child.exitCode===null)first.child.kill('SIGKILL');
  await first.exit;
 }
}));

const launcherPath=fileURLToPath(new URL('../scripts/omh-launcher.mjs',import.meta.url));
test('the launcher establishes IPC and relays shutdown to the daemon', ()=>dir(async d=>{
 const state=join(d,'state');
 const heartbeatFile=join(state,'daemon-health.json');
 const lockFile=join(state,'daemon.lock');
 // The launcher is the console-facing process: on POSIX it receives the
 // console signal and relays shutdown over IPC. On Windows a console signal
 // sent to a child process terminates it instead of invoking its handler,
 // so the shutdown is requested over the launcher's own IPC channel there.
 const useIpc=process.platform==='win32';
 const child=spawn(process.execPath,[launcherPath],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:useIpc?['ignore','pipe','pipe','ipc']:['ignore','pipe','pipe'],
  detached:true,windowsHide:true
 });
 let stderr='';
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exit=new Promise(resolve=>child.once('close',resolve));
 // If the launcher is killed, its daemon child is orphaned. Read the daemon
 // pid from the lock file and terminate it so a failed test leaves no orphan.
 const killDaemon=async()=>{
  try{
   const lock=JSON.parse(await readFile(lockFile,'utf8'));
   if(Number.isInteger(lock.pid)&&lock.pid>0){
    try{process.kill(lock.pid,'SIGKILL');}catch{}
    for(let i=0;i<50;i++){
     try{process.kill(lock.pid,0);}catch(error){if(error.code==='ESRCH')return;}
     await delay(100);
    }
   }
  }catch{}
 };
 try{
  // Wait until the daemon (forked by the launcher) is online and idle.
  let online=false;
  for(let i=0;i<80;i++){
   if(child.exitCode!==null)throw Error('Launcher exited prematurely: '+stderr);
   online=(await readHeartbeat(heartbeatFile)).online;
   if(online)break;
   await delay(100);
  }
  assert.equal(online,true,stderr);
  const first=await readHeartbeat(heartbeatFile);
  let second;
  for(let i=0;i<50;i++){
   second=await readHeartbeat(heartbeatFile);
   if(second.lastSeen!==first.lastSeen)break;
   await delay(100);
  }
  assert.notEqual(second.lastSeen,first.lastSeen);
  const daemonPid=second.pid;
  assert.ok(Number.isInteger(daemonPid)&&daemonPid>0);
  assert.notEqual(daemonPid,child.pid);
  // Shut down the launcher; it relays shutdown to the daemon over IPC.
  if(useIpc)child.send({type:'omh-shutdown'});
  else child.kill('SIGINT');
  const deadline=new AbortController();
  const code=await Promise.race([
   exit,
   delay(10000,undefined,{signal:deadline.signal}).then(()=>{throw Error('Launcher shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0,stderr);
  assert.equal((await readHeartbeat(heartbeatFile)).online,false);
  await assert.rejects(readFile(lockFile),{code:'ENOENT'});
  // No orphaned daemon: its pid is gone.
  if(process.platform!=='win32'){
   assert.throws(()=>process.kill(daemonPid,0),{code:'ESRCH'});
  }
 }finally{
  if(child.exitCode===null)child.kill('SIGKILL');
  await exit;
  await killDaemon();
 }
}));

test('daemon ignores malformed and unrelated IPC messages', ()=>dir(async d=>{
 const state=join(d,'state');
 const heartbeatFile=join(state,'daemon-health.json');
 const lockFile=join(state,'daemon.lock');
 const child=spawn(process.execPath,[daemonPath],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:['ignore','ignore','pipe','ipc'],
  detached:true,windowsHide:true
 });
 let stderr='';
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exit=new Promise(resolve=>child.once('close',resolve));
 try{
  // Wait until the daemon is online and idle.
  let online=false;
  for(let i=0;i<80;i++){
   if(child.exitCode!==null)throw Error('Daemon exited prematurely: '+stderr);
   online=(await readHeartbeat(heartbeatFile)).online;
   if(online)break;
   await delay(100);
  }
  assert.equal(online,true,stderr);
  const first=await readHeartbeat(heartbeatFile);
  let second;
  for(let i=0;i<50;i++){
   second=await readHeartbeat(heartbeatFile);
   if(second.lastSeen!==first.lastSeen)break;
   await delay(100);
  }
  assert.notEqual(second.lastSeen,first.lastSeen);
  // Malformed and unrelated messages must be ignored: the daemon stays up.
  // The shutdown message must match exactly — a plain object whose only own
  // key is `type` with the value 'omh-shutdown'. Extra properties are rejected.
  const junk=['hello',42,null,{type:'restart'},{type:'omh-shutdown-now'},{type:'omh-shutdown',extra:'ignored'}];
  for(const message of junk){
   child.send(message);
   await delay(500);
   assert.equal(child.exitCode,null,'daemon exited after IPC message: '+JSON.stringify(message));
   assert.equal((await readHeartbeat(heartbeatFile)).online,true,'heartbeat offline after IPC message: '+JSON.stringify(message));
  }
  // Only the exact shutdown message shuts the daemon down.
  child.send({type:'omh-shutdown'});
  const deadline=new AbortController();
  const code=await Promise.race([
   exit,
   delay(5000,undefined,{signal:deadline.signal}).then(()=>{throw Error('Daemon shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0,stderr);
  assert.equal((await readHeartbeat(heartbeatFile)).online,false);
  await assert.rejects(readFile(lockFile),{code:'ENOENT'});
 }finally{
  if(child.exitCode===null)child.kill('SIGKILL');
  await exit;
 }
}));

test('repeated shutdown requests to the launcher are idempotent', ()=>dir(async d=>{
 const state=join(d,'state');
 const heartbeatFile=join(state,'daemon-health.json');
 const lockFile=join(state,'daemon.lock');
 // The launcher is the console-facing process: on POSIX it receives the
 // console signal and relays shutdown over IPC. On Windows a console signal
 // sent to a child process terminates it instead of invoking its handler,
 // so the shutdown is requested over the launcher's own IPC channel there.
 const useIpc=process.platform==='win32';
 const child=spawn(process.execPath,[launcherPath],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:useIpc?['ignore','pipe','pipe','ipc']:['ignore','pipe','pipe'],
  detached:true,windowsHide:true
 });
 let stderr='';
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exit=new Promise(resolve=>child.once('close',resolve));
 // If the launcher is killed, its daemon child is orphaned. Read the daemon
 // pid from the lock file and terminate it so a failed test leaves no orphan.
 const killDaemon=async()=>{
  try{
   const lock=JSON.parse(await readFile(lockFile,'utf8'));
   if(Number.isInteger(lock.pid)&&lock.pid>0){
    try{process.kill(lock.pid,'SIGKILL');}catch{}
    for(let i=0;i<50;i++){
     try{process.kill(lock.pid,0);}catch(error){if(error.code==='ESRCH')return;}
     await delay(100);
    }
   }
  }catch{}
 };
 try{
  // Wait until the daemon (forked by the launcher) is online and idle.
  let online=false;
  for(let i=0;i<80;i++){
   if(child.exitCode!==null)throw Error('Launcher exited prematurely: '+stderr);
   online=(await readHeartbeat(heartbeatFile)).online;
   if(online)break;
   await delay(100);
  }
  assert.equal(online,true,stderr);
  const first=await readHeartbeat(heartbeatFile);
  let second;
  for(let i=0;i<50;i++){
   second=await readHeartbeat(heartbeatFile);
   if(second.lastSeen!==first.lastSeen)break;
   await delay(100);
  }
  assert.notEqual(second.lastSeen,first.lastSeen);
  const daemonPid=second.pid;
  assert.ok(Number.isInteger(daemonPid)&&daemonPid>0);
  assert.notEqual(daemonPid,child.pid);
  // Send two shutdown requests in quick succession. The second must be
  // ignored (idempotent): the daemon must still exit gracefully, not be
  // force-killed. A force-killed daemon would leave its heartbeat and lock
  // behind, so their removal proves the exit was graceful.
  if(useIpc){child.send({type:'omh-shutdown'});child.send({type:'omh-shutdown'});}
  else{child.kill('SIGINT');child.kill('SIGINT');}
  const deadline=new AbortController();
  const code=await Promise.race([
   exit,
   delay(10000,undefined,{signal:deadline.signal}).then(()=>{throw Error('Launcher shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0,stderr);
  assert.equal((await readHeartbeat(heartbeatFile)).online,false);
  await assert.rejects(readFile(lockFile),{code:'ENOENT'});
  // No orphaned daemon: its pid is gone.
  if(process.platform!=='win32'){
   assert.throws(()=>process.kill(daemonPid,0),{code:'ESRCH'});
  }
 }finally{
  if(child.exitCode===null)child.kill('SIGKILL');
  await exit;
  await killDaemon();
 }
}));

test('the launcher ignores malformed IPC messages', ()=>dir(async d=>{
 const state=join(d,'state');
 const heartbeatFile=join(state,'daemon-health.json');
 const lockFile=join(state,'daemon.lock');
 // Spawn the launcher with an IPC channel on all platforms so its IPC
 // handler is exercised (on POSIX the launcher normally receives SIGINT).
 const child=spawn(process.execPath,[launcherPath],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:['ignore','pipe','pipe','ipc'],
  detached:true,windowsHide:true
 });
 let stderr='';
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exit=new Promise(resolve=>child.once('close',resolve));
 // If the launcher is killed, its daemon child is orphaned. Read the daemon
 // pid from the lock file and terminate it so a failed test leaves no orphan.
 const killDaemon=async()=>{
  try{
   const lock=JSON.parse(await readFile(lockFile,'utf8'));
   if(Number.isInteger(lock.pid)&&lock.pid>0){
    try{process.kill(lock.pid,'SIGKILL');}catch{}
    for(let i=0;i<50;i++){
     try{process.kill(lock.pid,0);}catch(error){if(error.code==='ESRCH')return;}
     await delay(100);
    }
   }
  }catch{}
 };
 try{
  // Wait until the daemon (forked by the launcher) is online and idle.
  let online=false;
  for(let i=0;i<80;i++){
   if(child.exitCode!==null)throw Error('Launcher exited prematurely: '+stderr);
   online=(await readHeartbeat(heartbeatFile)).online;
   if(online)break;
   await delay(100);
  }
  assert.equal(online,true,stderr);
  const first=await readHeartbeat(heartbeatFile);
  let second;
  for(let i=0;i<50;i++){
   second=await readHeartbeat(heartbeatFile);
   if(second.lastSeen!==first.lastSeen)break;
   await delay(100);
  }
  assert.notEqual(second.lastSeen,first.lastSeen);
  const daemonPid=second.pid;
  assert.ok(Number.isInteger(daemonPid)&&daemonPid>0);
  assert.notEqual(daemonPid,child.pid);
  // Malformed and unrelated IPC messages to the launcher must be ignored:
  // the launcher and its daemon stay up. The shutdown message must match
  // exactly — a plain object whose only own key is `type` with the value
  // 'omh-shutdown'. Extra properties are rejected.
  const junk=['hello',42,null,{type:'restart'},{type:'omh-shutdown-now'},{type:'omh-shutdown',extra:'ignored'}];
  for(const message of junk){
   child.send(message);
   await delay(500);
   assert.equal(child.exitCode,null,'launcher exited after IPC message: '+JSON.stringify(message));
   assert.equal((await readHeartbeat(heartbeatFile)).online,true,'daemon heartbeat offline after IPC message: '+JSON.stringify(message));
  }
  // Only the exact shutdown message shuts the launcher (and its daemon) down.
  child.send({type:'omh-shutdown'});
  const deadline=new AbortController();
  const code=await Promise.race([
   exit,
   delay(10000,undefined,{signal:deadline.signal}).then(()=>{throw Error('Launcher shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0,stderr);
  assert.equal((await readHeartbeat(heartbeatFile)).online,false);
  await assert.rejects(readFile(lockFile),{code:'ENOENT'});
  // No orphaned daemon: its pid is gone.
  if(process.platform!=='win32'){
   assert.throws(()=>process.kill(daemonPid,0),{code:'ESRCH'});
  }
 }finally{
  if(child.exitCode===null)child.kill('SIGKILL');
  await exit;
  await killDaemon();
 }
}));
