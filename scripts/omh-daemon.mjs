#!/usr/bin/env node
/** Single-worker OMH daemon. Run under systemd/launchd/supervisor to keep alive. */
import {mkdir,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {TaskQueue} from '../modules/task-queue.mjs';
import {NativeReadApprovals,NativeCreateApprovals} from '../modules/native-read-approvals.mjs';
import {makeHandlers} from '../modules/queue-handlers.mjs';
import {Scheduler} from '../modules/scheduler.mjs';
import {TraceJournal} from '../modules/trace-journal.mjs';
import {writeHeartbeat,clearHeartbeat} from '../modules/runtime-health.mjs';
import {acquireDaemonLock} from '../modules/daemon-lock.mjs';
import {errorDiagnostic} from '../modules/trace.mjs';
const workspace=resolve(process.env.OMH_WORKSPACE||process.cwd());
const state=resolve(process.env.OMH_STATE_DIR||join(workspace,'.omh'));
const tickMs=Number(process.env.OMH_TICK_MS||5000);
if(!Number.isInteger(tickMs)||tickMs<1000||tickMs>60000)throw Error('OMH_TICK_MS must be 1000..60000');
await mkdir(state,{recursive:true});
const lock=join(state,'daemon.lock');
const heartbeatFile=join(state,'daemon-health.json');
await acquireDaemonLock(lock);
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
 // We own the daemon lock. Retire any recent heartbeat left by a crashed predecessor.
 await clearHeartbeat(heartbeatFile);
 const queue=await new TaskQueue(join(state,'tasks.json'),makeHandlers(workspace,{stateDir:state,nativeAgentHost:{authorize:(request,options)=>new NativeReadApprovals(state).authorize(request,options),authorizeCreate:(request,options)=>new NativeCreateApprovals(state).authorize(request,options)}})).load();
 const scheduler=await new Scheduler(join(state,'schedules.json'),queue).load();
 // Advertise readiness only after both stores have finished recovery.
 await heartbeat();
 heartbeatTimer=setInterval(heartbeat,2000);
 while(!shutdown.signal.aborted){
  try{
   await scheduler.tick();
   if(shutdown.signal.aborted)break;
   const task=await queue.runNext();
   if(task){await trace.record('task.finished',{id:task.id,kind:task.kind,status:task.status,error:task.error});for(const event of task.result?.events||[])await trace.record('agent.event',event);}
  }catch(e){process.stderr.write('OMH daemon: '+errorDiagnostic(e)+'\n');}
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
  await rm(lock,{force:true});
 }
 // Release the IPC channel (if any): an open channel keeps the event loop
 // alive, so the process could not exit after a shutdown requested over IPC.
 if(typeof process.disconnect==='function')process.disconnect();
}
