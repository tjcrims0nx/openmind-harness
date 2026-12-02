/** Persistent interval scheduler, safe for a CLI producer and daemon consumer. */
import {readFile,writeFile,mkdir,rename,open,rm,stat} from 'node:fs/promises';
import {dirname,basename} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {quarantineCorruptFile,isCorruptStateError,operationalReadError} from './state-recovery.mjs';
export class Scheduler{
 // `now` is the clock the scheduler reads for due times. It defaults to
 // the wall clock; tests pass a controlled clock so when a task becomes
 // due, a repeated tick, and a restart can be asserted deterministically.
 // The lock-staleness check still reads the wall clock: it measures how
 // long a lock file has sat on disk, not when a schedule is due.
 constructor(file,queue,{now=Date.now}={}){this.file=file;this.queue=queue;this.now=now;this.jobs=[];this.recovered=false;this.quarantined=null;}
 async #loadLocked(){
  let raw;
  try{raw=await readFile(this.file,'utf8');}
  catch(e){if(e.code==='ENOENT'){this.jobs=[];return this;}throw operationalReadError(this.file,e);}
  let data;
  try{data=JSON.parse(raw);if(!Array.isArray(data.jobs))throw Error('Invalid scheduler');}
  catch(e){
   if(!isCorruptStateError(e))throw e;
   const dest=await quarantineCorruptFile(this.file,raw);
   if(dest){this.recovered=true;this.quarantined=basename(dest);}
   this.jobs=[];
   return this;
  }
  // Legacy persisted schedules may carry a baked-in approval flag in
  // their inputs (stored before approval stripping existed). Strip it
  // on load so a previously stored approval can never be replayed on
  // a later tick. Approval is per-execution, granted by a human at
  // execution time -- it is never a durable property of a schedule.
  for(const job of data.jobs){
   if(job&&job.input&&typeof job.input==='object')delete job.input.approved;
  }
  this.jobs=data.jobs;
  return this;
 }
 async load(){return this.#locked(async()=>this.#loadLocked());}
 async save(){await mkdir(dirname(this.file),{recursive:true});const tmp=this.file+'.'+randomUUID()+'.tmp';await writeFile(tmp,JSON.stringify({version:1,jobs:this.jobs},null,2),{mode:0o600});await rename(tmp,this.file);}
 async #locked(fn){
  await mkdir(dirname(this.file),{recursive:true});const lock=this.file+'.lock';let h;
  for(let i=0;i<100;i++){
   try{h=await open(lock,'wx',0o600);break;}
   catch(e){if(e.code!=='EEXIST')throw e;try{if(Date.now()-(await stat(lock)).mtimeMs>900000)await rm(lock,{force:true});}catch(e){if(e.code!=='ENOENT')throw e;}await delay(50);}
  }
  if(!h)throw Error('Scheduler lock unavailable');
  try{await this.#loadLocked();return await fn();}finally{await h.close();await rm(lock,{force:true});}
 }
 async add({kind,input={},everyMs,enabled=true}={}){
  if(!Object.hasOwn(this.queue.handlers,kind)||!Number.isInteger(everyMs)||everyMs<60000||everyMs>31536000000)throw TypeError('Invalid schedule');
  // Approval is per-execution, granted by a human at execution time. It is
  // never stored in a schedule: a baked-in approval would let an
  // approval-gated operation execute on every tick with no human in the loop.
  const storedInput={...input};
  delete storedInput.approved;
  return this.#locked(async()=>{const j={id:randomUUID(),kind,input:structuredClone(storedInput),everyMs,enabled,nextAt:this.now()+everyMs};this.jobs.push(j);await this.save();return structuredClone(j);});
 }
 async tick(now=this.now()){
  if(!Number.isFinite(now))throw TypeError('Invalid timestamp');
  return this.#locked(async()=>{
   const ready=[];
   for(const job of this.jobs){
    if(!job.enabled||job.nextAt>now)continue;
    // If the queue write succeeded before the schedule write failed, reuse that occurrence.
    const idempotencyKey=`schedule:${job.id}:${job.nextAt}`;
    ready.push(await this.queue.enqueue(job.kind,job.input,{idempotencyKey}));
    job.nextAt=now+job.everyMs;
   }
   if(ready.length)await this.save();
   return ready;
  });
 }
 /** Explicitly resume a paused schedule, starting its next occurrence in the future. */
 async resume(id){
  if(typeof id!=='string'||!id)throw new TypeError('Schedule id required');
  return this.#locked(async()=>{
   const job=this.jobs.find(j=>j.id===id);
   if(!job)throw Error('Schedule unknown');
   if(job.enabled)throw Error('Schedule already enabled');
   job.enabled=true;
   job.nextAt=this.now()+job.everyMs;
   await this.save();
   return structuredClone(job);
  });
 }
 /** Prevent future schedule ticks; already-enqueued tasks are unaffected. */
 async pause(id){
  if(typeof id!=='string'||!id)throw new TypeError('Schedule id required');
  return this.#locked(async()=>{
   const job=this.jobs.find(j=>j.id===id);
   if(!job)return null;
   if(job.enabled){job.enabled=false;await this.save();}
   return structuredClone(job);
  });
 }
 list(){return structuredClone(this.jobs);}
}
