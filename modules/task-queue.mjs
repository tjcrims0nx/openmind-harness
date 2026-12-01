/** Durable, single-executor-per-task queue with atomic file locks. */
import {readFile,writeFile,rename,mkdir,open,rm,stat} from 'node:fs/promises';
import {dirname,basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {quarantineCorruptFile,isCorruptStateError,operationalReadError} from './state-recovery.mjs';
const STATES=new Set(['queued','running','completed','failed','cancelled']);
const STALE_MS=15*60*1000;
const ABANDONED_MS=60*60*1000;
const CANCELLATION_POLL_MS=250;
const DEFAULT_MAX_ATTEMPTS=3;
export class TaskQueue {
 constructor(file,handlers={},{leaseRefreshMs=60000}={}){
  if(typeof file!=='string'||!file)throw TypeError('File required');
  if(!Number.isInteger(leaseRefreshMs)||leaseRefreshMs<1)throw TypeError('Invalid lease refresh interval');
  this.file=file;this.handlers=handlers;this.leaseRefreshMs=leaseRefreshMs;this.tasks=[];this.recovered=false;this.quarantined=null;
 }
 // Read assuming the caller holds the queue lock. Only a parse/shape
 // failure is corruption (quarantine, start empty); any other read error
 // is operational and fails closed, unquarantined.
 async #readLocked(){
  let raw;
  try{raw=await readFile(this.file,'utf8');}
  catch(e){if(e.code==='ENOENT')return [];throw operationalReadError(this.file,e);}
  let data;
  try{
   data=JSON.parse(raw);
   if(!Array.isArray(data.tasks))throw Error('Invalid queue');
   return data.tasks.map(t=>{
    if(!t||!STATES.has(t.status)||typeof t.id!=='string'||typeof t.kind!=='string')throw Error('Invalid task');
    return t;
   });
  }catch(e){
   if(!isCorruptStateError(e))throw e;
   const dest=await quarantineCorruptFile(this.file,raw);
   if(dest){this.recovered=true;this.quarantined=basename(dest);}
   return [];
  }
 }
 // Read-only snapshot for polling (cancellation watch): never quarantines.
 // A corrupt or unreadable snapshot is retried on the next poll.
 async #readSnapshot(){
  try{
   const data=JSON.parse(await readFile(this.file,'utf8'));
   if(!Array.isArray(data.tasks))return [];
   return data.tasks.filter(t=>t&&STATES.has(t.status)&&typeof t.id==='string'&&typeof t.kind==='string');
  }catch{return [];}
 }
 #recover(tasks){
  const now=Date.now();
  return tasks.map(task=>{
   if(task.status!=='running')return task;
   // A running task is stale only when its liveness lease has gone quiet.
   // The lease (lastSeenAt) is refreshed while the worker executes; fall back
   // to startedAt for tasks written before the lease existed. A task with no
   // usable timestamp is treated as interrupted, as before.
   const lastSeen=Date.parse(task.lastSeenAt||task.startedAt);
   const staleMs=Number.isFinite(lastSeen)?now-lastSeen:Infinity;
   if(staleMs<=STALE_MS)return task;
   // A lease quiet for over an hour means the worker is not making progress:
   // it is dead (its pid may have been reused), stuck, or gone. Reclaim
   // regardless of the worker pid — this is the long-stop that bounds the
   // legacy-task and pid-reuse delays to 60 minutes.
   if(staleMs>ABANDONED_MS)return this.#reclaim(task,now);
   // In the 15–60 minute window, reclaim only when there is a worker pid
   // and that worker is dead. A live worker is never reclaimed (a blocked
   // event loop cannot cause a second worker to claim its task), and a
   // legacy task without a worker pid waits until the abandoned threshold.
   if(Number.isInteger(task.workerPid)&&task.workerPid>0){
    if(this.#workerAlive(task.workerPid))return task;
    return this.#reclaim(task,now);
   }
   return task;
  });
 }
 #reclaim(task,now){
  const error=task.cancelRequestedAt?'Worker stopped before confirming cancellation':
   task.attempts>=DEFAULT_MAX_ATTEMPTS?'Crash recovery attempt limit reached':null;
  if(error)return {...task,status:'failed',recovered:true,error,finishedAt:new Date(now).toISOString()};
  return {...task,status:'queued',recovered:true};
 }
 // Signal 0 checks whether a process exists without delivering a signal.
 // ESRCH means the worker is gone; EPERM (or any other error) means it is
 // alive or its state is uncertain, so treat it as alive — never reclaim
 // on uncertainty.
 #workerAlive(pid){
  try{process.kill(pid,0);return true;}
  catch(error){
   if(error&&error.code==='ESRCH')return false;
   return true;
  }
 }
 async load(){return this.#locked(async()=>this);}
 async #persist(){await mkdir(dirname(this.file),{recursive:true});const tmp=this.file+'.'+randomUUID()+'.tmp';await writeFile(tmp,JSON.stringify({version:1,tasks:this.tasks},null,2),{mode:0o600});await rename(tmp,this.file);}
 async save(){await this.#persist();}
 async #locked(fn){
  await mkdir(dirname(this.file),{recursive:true});
  const lock=this.file+'.lock';let h;
  for(let attempt=0;attempt<100;attempt++){
   try{h=await open(lock,'wx',0o600);break;}
   catch(e){
    if(e.code!=='EEXIST')throw e;
    try{if(Date.now()-(await stat(lock)).mtimeMs>STALE_MS)await rm(lock,{force:true});}
    catch(e){if(e.code!=='ENOENT')throw e;}
    await delay(50);
   }
  }
  if(!h)throw Error('Queue lock unavailable');
  try{
   const stored=await this.#readLocked();
   this.tasks=this.#recover(stored);
   if(this.tasks.some((task,index)=>task!==stored[index]))await this.#persist();
   return await fn();
  }
  finally{await h.close();await rm(lock,{force:true});}
 }
 async enqueue(kind,input={}, {idempotencyKey}={}){
  if(idempotencyKey!==undefined&&(typeof idempotencyKey!=='string'||!idempotencyKey))throw TypeError('Invalid idempotency key');
  const [task]=await this.#enqueue([{kind,input}],false,idempotencyKey);
  return task;
 }
 async enqueueSequence(steps){
  return this.#enqueue(steps,true);
 }
 async #enqueue(steps,sequential,idempotencyKey){
  for(const {kind} of steps){
   if(typeof kind!=='string'||!Object.hasOwn(this.handlers,kind)||typeof this.handlers[kind]!=='function')throw TypeError('Unregistered task kind');
  }
  return this.#locked(async()=>{
   if(idempotencyKey!==undefined){
    const existing=this.tasks.find(task=>task.idempotencyKey===idempotencyKey);
    if(existing)return [structuredClone(existing)];
   }
   const tasks=[];
   for(const {kind,input} of steps){
    const task={id:randomUUID(),kind,input:structuredClone(input),status:'queued',createdAt:new Date().toISOString(),attempts:0};
    if(idempotencyKey!==undefined)task.idempotencyKey=idempotencyKey;
    if(sequential&&tasks.length)task.dependsOn=tasks.at(-1).id;
    tasks.push(task);
   }
   this.tasks.push(...tasks);
   await this.#persist();
   return structuredClone(tasks);
  });
 }
 list(){return structuredClone(this.tasks);}
 /** Cancel queued work or record a request for a running, cancellable handler. */
 async cancel(id){
  if(typeof id!=='string'||!id)throw new TypeError('Task id required');
  return this.#locked(async()=>{
   const t=this.tasks.find(x=>x.id===id);
   if(!t)return null;
   if(t.status==='running'){
    if(t.cancellable!==true)throw new Error('Cannot cancel a running task of this kind');
    if(t.cancelRequestedAt)return structuredClone(t);
    t.cancelRequestedAt=new Date().toISOString();
   }else if(t.status==='queued'){
    t.status='cancelled';
    t.finishedAt=new Date().toISOString();
   }else return structuredClone(t);
   await this.#persist();return structuredClone(t);
  });
 }
 /** Explicit retry of a failed task; no unbounded automatic retries. */
 async retry(id,{maxAttempts=DEFAULT_MAX_ATTEMPTS}={}){
  if(typeof id!=='string'||!id)throw new TypeError('Task id required');
  if(!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>10)throw new RangeError('Invalid retry limit');
  return this.#locked(async()=>{
   const t=this.tasks.find(x=>x.id===id);
   if(!t)return null;
   if(t.status!=='failed')throw new Error('Only failed tasks can be retried');
   if(t.attempts>=maxAttempts)throw new Error('Retry limit reached');
   t.status='queued';delete t.error;delete t.finishedAt;delete t.cancelRequestedAt;
   await this.#persist();return structuredClone(t);
  });
 }

 async refresh(){return this.load();}
 async runNext(){return this.#run();}
 async runById(id){
  if(typeof id!=='string')return null;
  return this.#run(id);
 }
 async #run(id){
  const task=await this.#locked(async()=>{
   // Resolve descendants of explicitly cancelled prerequisites. Failed jobs
   // remain retryable, so their dependents must remain queued and blocked.
   // Propagate cancellations through longer workflow chains in one transaction.
   const byId=new Map(this.tasks.map(t=>[t.id,t]));
   let changed=false;
   for(let pass=0;pass<this.tasks.length;pass++){
    let advanced=false;
    for(const blocked of this.tasks){
     if(blocked.status!=='queued'||!blocked.dependsOn)continue;
     const parent=byId.get(blocked.dependsOn);
     if(parent&&parent.status==='cancelled'){
      blocked.status='cancelled';
      blocked.error=`Dependency ${parent.id} ended as ${parent.status}`;
      blocked.finishedAt=new Date().toISOString();
      advanced=true;changed=true;
     }
    }
    if(!advanced)break;
   }
   if(changed)await this.#persist();
   const completed=new Set(this.tasks.filter(t=>t.status==='completed').map(t=>t.id));
   const t=this.tasks.find(x=>(id===undefined||x.id===id)&&x.status==='queued'&&
    (x.dependsOn===undefined||completed.has(x.dependsOn)));
   if(!t)return null;
   t.status='running';t.startedAt=new Date().toISOString();t.lastSeenAt=t.startedAt;t.workerPid=process.pid;t.attempts=(t.attempts||0)+1;
   t.cancellable=this.handlers[t.kind]?.cancellable===true;
   await this.#persist();return structuredClone(t);
  });
  if(!task)return null;
  const cancellation=new AbortController();
  const stopPolling=new AbortController();
  const monitor=task.cancellable?this.#watchCancellation(task,cancellation,stopPolling.signal):null;
  const leaseStop=new AbortController();
  const lease=this.#refreshLease(task,leaseStop);
  let result,error,cancelled=false;
  try{
   const fn=this.handlers[task.kind];
   if(typeof fn!=='function')throw Error('Handler unavailable');
   result=await fn(structuredClone(task.input),{signal:cancellation.signal});
  }catch(e){
   cancelled=cancellation.signal.aborted&&e===cancellation.signal.reason;
   if(!cancelled)error=String(e?.message||e);
  }finally{
   stopPolling.abort();
   leaseStop.abort();
   await monitor;
   await lease;
  }
  return this.#locked(async()=>{
   const t=this.tasks.find(x=>x.id===task.id);
   if(!t)throw Error('Task disappeared');
   // A stale lease may have been recovered/reclaimed by another worker.
   if(t.status!=='running'||t.attempts!==task.attempts)return structuredClone(t);
   if(cancelled){t.status='cancelled';}
   else if(error!==undefined){t.error=error;t.status='failed';}
   else{t.result=result;t.status='completed';delete t.error;}
   t.finishedAt=new Date().toISOString();
   await this.#persist();return structuredClone(t);
  });
 }
 async #watchCancellation(task,controller,stop){
  while(!stop.aborted){
   try{
    await delay(CANCELLATION_POLL_MS,undefined,{signal:stop});
    const tasks=await this.#readSnapshot();
    const current=tasks.find(item=>item.id===task.id);
    if(!stop.aborted&&current?.status==='running'&&current.attempts===task.attempts&&current.cancelRequestedAt){
     controller.abort();
     return;
    }
   }catch{
    // An unavailable snapshot can be retried on the next poll.
   }
  }
 }
 /** Keep the claimed task's liveness lease fresh while its handler runs. */
 async #refreshLease(task,stop){
  while(!stop.signal.aborted){
   try{
    await delay(this.leaseRefreshMs,undefined,{signal:stop.signal});
   }catch{
    return;
   }
   if(stop.signal.aborted)return;
   try{
    await this.#locked(async()=>{
     const t=this.tasks.find(x=>x.id===task.id);
     // The lease is lost when another worker recovered or reclaimed the task.
     if(!t||t.status!=='running'||t.attempts!==task.attempts){stop.abort();return;}
     t.lastSeenAt=new Date().toISOString();
     await this.#persist();
    });
   }catch{
    // A transient lock or snapshot error leaves the lease to the next refresh.
   }
  }
 }
}
