#!/usr/bin/env node
/** Single-worker OMH daemon. Run under systemd/launchd/supervisor to keep alive. */
import {open,mkdir,rm,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {TaskQueue} from '../modules/task-queue.mjs';
import {makeHandlers} from '../modules/queue-handlers.mjs';
import {Scheduler} from '../modules/scheduler.mjs';
import {TraceJournal} from '../modules/trace-journal.mjs';
import {writeHeartbeat,clearHeartbeat} from '../modules/runtime-health.mjs';
import {isProcessAlive} from '../modules/state-recovery.mjs';
const workspace=resolve(process.env.OMH_WORKSPACE||process.cwd());
const state=resolve(process.env.OMH_STATE_DIR||join(workspace,'.omh'));
const tickMs=Number(process.env.OMH_TICK_MS||5000);
if(!Number.isInteger(tickMs)||tickMs<1000||tickMs>60000)throw Error('OMH_TICK_MS must be 1000..60000');
await mkdir(state,{recursive:true});
const lock=join(state,'daemon.lock');
const heartbeatFile=join(state,'daemon-health.json');
// Remove a stale daemon lock only after proving its owner is dead.
// Returns true when the lock was removed. Fails closed (returns false)
// when the lock is unreadable, unparseable, has no usable pid, or its
// owner is alive or uncertain.
const reclaimStaleDaemonLock=async()=>{
 let parsed;
 try{parsed=JSON.parse(await readFile(lock,'utf8'));}
 catch{return false;}
 if(!parsed||!Number.isInteger(parsed.pid)||parsed.pid<=0)return false;
 if(isProcessAlive(parsed.pid))return false;
 try{await rm(lock,{force:true});}
 catch{return false;}
 process.stderr.write('OMH daemon: removed stale lock (previous worker pid '+parsed.pid+' is gone)\n');
 return true;
};
// Acquire the daemon lock. If a lock file already exists, recover only when
// its owner is provably dead (a stale lock from a crashed worker); a live
// owner — or a lock whose owner cannot be determined — still blocks startup.
let handle;
try{
 handle=await open(lock,'wx',0o600);
}catch(error){
 if(error.code!=='EEXIST')throw error;
 if(!(await reclaimStaleDaemonLock())){
  throw new Error('OMH daemon already locked; verify no live worker before removing daemon.lock',{cause:error});
 }
 try{
  handle=await open(lock,'wx',0o600);
 }catch(retryError){
  if(retryError.code==='EEXIST')throw new Error('OMH daemon already locked; verify no live worker before removing daemon.lock',{cause:retryError});
  throw retryError;
 }
}
const shutdown=new AbortController();
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>shutdown.abort());
// The shutdown message must match exactly: a plain object whose only own
// key is `type` with the value 'omh-shutdown'. Anything else is ignored.
const isShutdownMessage=message=>
 message!==null&&typeof message==='object'&&!Array.isArray(message)&&
 Object.keys(message).length===1&&message.type==='omh-shutdown';
// A parent can also request a graceful shutdown over an IPC channel. This is
// the reliable mechanism on Windows, where a console signal sent to a
// detached worker terminates it instead of invoking its handler. No-op
// when the daemon was not started with an IPC channel.
if(typeof process.send==='function'){
 process.on('message',message=>{
  if(isShutdownMessage(message))shutdown.abort();
 });
}
const trace=new TraceJournal(join(state,'audit.jsonl'),{enabled:process.env.OMH_TRACE==='1'});
let heartbeatWrite;
let heartbeatTimer;
const heartbeat=()=>{
 if(heartbeatWrite)return heartbeatWrite;
 heartbeatWrite=writeHeartbeat(heartbeatFile)
  .catch(error=>process.stderr.write('OMH heartbeat error: '+String(error?.code||error?.name)+'\n'))
  .finally(()=>{heartbeatWrite=undefined;});
 return heartbeatWrite;
};
try{
 await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));
 await heartbeat();
 heartbeatTimer=setInterval(heartbeat,2000);
 const queue=await new TaskQueue(join(state,'tasks.json'),makeHandlers(workspace,{stateDir:state})).load();
 const scheduler=await new Scheduler(join(state,'schedules.json'),queue).load();
 while(!shutdown.signal.aborted){
  try{
   await scheduler.tick();
   if(shutdown.signal.aborted)break;
   const task=await queue.runNext();
   if(task){await trace.record('task.finished',{id:task.id,kind:task.kind,status:task.status,error:task.error});for(const event of task.result?.events||[])await trace.record('agent.event',event);}
  }catch(e){process.stderr.write('OMH daemon: '+e.message+'\n');}
  try{
   await delay(tickMs,undefined,{signal:shutdown.signal});
  }catch(error){
   if(error.name!=='AbortError')throw error;
  }
 }
}finally{
 clearInterval(heartbeatTimer);
 // Drain any in-flight write before clearing the heartbeat. Retain the lock
 // until cleanup completes so a replacement worker's heartbeat stays intact.
 try{
  await heartbeatWrite;
  await clearHeartbeat(heartbeatFile);
 }finally{
  await handle.close();
  await rm(lock,{force:true});
 }
 // Release the IPC channel (if any): an open channel keeps the event loop
 // alive, so the process could not exit after a shutdown requested over IPC.
 if(typeof process.disconnect==='function')process.disconnect();
}
