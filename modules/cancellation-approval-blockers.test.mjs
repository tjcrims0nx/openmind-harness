import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskQueue} from './task-queue.mjs';
import {Scheduler} from './scheduler.mjs';
import {WorkflowRunner} from './workflows.mjs';

async function fixture(fn) {
 const d=await mkdtemp(join(tmpdir(),'omh-cancel-approval-'));
 try {return await fn(d);}
 finally {await rm(d,{recursive:true,force:true});}
}

// A cancellation requested while a task runs does not rewrite the
// handler's actual outcome. A handler that finishes normally completed
// its operation: the result is retained as completed, and the
// cancellation request is preserved as cancelRequestedAt on the record.
test('a handler that finishes normally after cancellation is recorded as completed with its result retained',()=>fixture(async d=>{
 let entered,resume;
 const started=new Promise(resolve=>{entered=resolve;});
 const waiting=new Promise(resolve=>{resume=resolve;});
 const handler=Object.assign(async ()=>{
  entered();
  await waiting;
  return 'written';
 },{cancellable:true});
 const worker=new TaskQueue(join(d,'tasks.json'),{work:handler});
 const task=await worker.enqueue('work');
 const running=worker.runNext();
 await started;
 await new TaskQueue(join(d,'tasks.json')).cancel(task.id);
 resume();
 const finished=await running;
 assert.equal(finished.status,'completed');
 assert.equal(finished.result,'written');
 assert.ok(typeof finished.cancelRequestedAt==='string','cancellation request timestamp is preserved');
}));

// A handler that errors after a cancellation was requested failed: the
// error is recorded, and the cancellation request is preserved as
// cancelRequestedAt on the record.
test('a handler that errors after cancellation is recorded as failed with the error preserved',()=>fixture(async d=>{
 let entered,resume;
 const started=new Promise(resolve=>{entered=resolve;});
 const waiting=new Promise(resolve=>{resume=resolve;});
 const handler=Object.assign(async ()=>{
  entered();
  await waiting;
  throw new Error('handler failed');
 },{cancellable:true});
 const worker=new TaskQueue(join(d,'tasks.json'),{work:handler});
 const task=await worker.enqueue('work');
 const running=worker.runNext();
 await started;
 await new TaskQueue(join(d,'tasks.json')).cancel(task.id);
 resume();
 const finished=await running;
 assert.equal(finished.status,'failed');
 assert.equal(finished.result,undefined);
 assert.match(finished.error,/handler failed/);
 assert.ok(typeof finished.cancelRequestedAt==='string','cancellation request timestamp is preserved');
}));

// Approval is per-execution and granted by a human at execution time.
// It must never be baked into a stored schedule and replayed on every
// tick: a scheduled approval-gated operation would otherwise execute
// indefinitely with no human in the loop.
test('a schedule does not replay a stored approval flag',()=>fixture(async d=>{
 const queue=await new TaskQueue(join(d,'tasks.json'),{work:async()=>({ok:true})}).load();
 const scheduler=await new Scheduler(join(d,'schedules.json'),queue).load();
 await scheduler.add({kind:'work',input:{approved:true,marker:'scheduled'},everyMs:60000});
 await scheduler.tick(Date.now()+120000);
 const [task]=queue.list();
 assert.ok(task,'scheduled task was enqueued');
 assert.equal(task.input.marker,'scheduled');
 assert.equal('approved' in task.input,false);
}));

// A legacy persisted schedule written before approval stripping
// existed may still carry a baked-in approval flag on disk. Loading
// it must strip the flag, so the stored approval can never be
// replayed on a later tick.
test('a legacy persisted schedule cannot replay a stored approval flag',()=>fixture(async d=>{
 const {writeFile,mkdir}=await import('node:fs/promises');
 await mkdir(d,{recursive:true});
 const legacy={version:1,jobs:[{id:'legacy-1',kind:'work',input:{approved:true,marker:'legacy'},everyMs:60000,enabled:true,nextAt:Date.now()-1000}]};
 await writeFile(join(d,'schedules.json'),JSON.stringify(legacy));
 const queue=await new TaskQueue(join(d,'tasks.json'),{work:async()=>({ok:true})}).load();
 const scheduler=await new Scheduler(join(d,'schedules.json'),queue).load();
 // The flag is gone from the loaded job before any tick runs.
 assert.equal('approved' in scheduler.list()[0].input,false);
 await scheduler.tick(Date.now()+120000);
 const [task]=queue.list();
 assert.ok(task,'legacy schedule still ticks');
 assert.equal(task.input.marker,'legacy');
 assert.equal('approved' in task.input,false);
}));

// End-to-end: an approval-gated operation must fail closed without
// fresh authorization. The schedule stores an approval flag, the
// scheduler strips it, and the gated handler (the real MemoryStore
// approval gate) rejects the execution -- the operation does not run
// and no side effect is recorded.
test('an approval-gated operation fails closed when its stored approval is stripped',()=>fixture(async d=>{
 const {MemoryStore}=await import('./memory.mjs');
 const store=new MemoryStore(join(d,'memory.json'));
 const handler=async input=>{await store.add({scope:'global',title:'gated',content:'must not store',approved:input.approved});return {stored:true};};
 const queue=await new TaskQueue(join(d,'tasks.json'),{work:handler}).load();
 const scheduler=await new Scheduler(join(d,'schedules.json'),queue).load();
 await scheduler.add({kind:'work',input:{approved:true},everyMs:60000});
 await scheduler.tick(Date.now()+120000);
 const [task]=queue.list();
 assert.ok(task,'gated task was enqueued without its stored approval');
 assert.equal('approved' in task.input,false);
 const finished=await queue.runById(task.id);
 assert.equal(finished.status,'failed');
 assert.match(finished.error,/approval/i);
 assert.equal(store.list().length,0,'gated operation did not execute');
}));
test('a workflow step does not replay a stored approval flag',()=>fixture(async d=>{
 const queue=await new TaskQueue(join(d,'tasks.json'),{work:async()=>({ok:true})}).load();
 const runner=new WorkflowRunner(queue);
 const {taskIds}=await runner.submit({name:'approval-workflow',steps:[{kind:'work',input:{approved:true,marker:'workflow'}}]});
 assert.equal(taskIds.length,1);
 const [task]=queue.list();
 assert.equal(task.id,taskIds[0]);
 assert.equal(task.input.marker,'workflow');
 assert.equal('approved' in task.input,false);
}));

// Only a handler that confirms the abort is recorded as cancelled: it
// waits for the abort signal and throws the signal's reason. The
// cancellation request timestamp is preserved on the record.
test('a handler that confirms the abort after cancellation is recorded as cancelled',()=>fixture(async d=>{
 let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const handler=Object.assign(async (input,{signal})=>{
  entered();
  if(signal.aborted)throw signal.reason;
  await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
  throw signal.reason;
 },{cancellable:true});
 const worker=new TaskQueue(join(d,'tasks.json'),{work:handler});
 const task=await worker.enqueue('work');
 const running=worker.runNext();
 await started;
 await new TaskQueue(join(d,'tasks.json')).cancel(task.id);
 const finished=await running;
 assert.equal(finished.status,'cancelled');
 assert.equal(finished.result,undefined);
 assert.ok(typeof finished.cancelRequestedAt==='string','cancellation request timestamp is preserved');
}));

// A task already in the persisted queue before the upgrade can carry a
// baked-in approval flag: schedule loading never touches it, and a
// first or sole workflow step has no dependsOn to gate it. Loading the
// queue must strip the flag, so the privileged handler requires fresh
// trusted approval before any side effect.
test('a legacy persisted queue task cannot replay a stored approval flag',()=>fixture(async d=>{
 const {writeFile,mkdir}=await import('node:fs/promises');
 await mkdir(d,{recursive:true});
 const legacy={version:1,tasks:[{id:'legacy-task-1',kind:'work',input:{approved:true,marker:'legacy'},status:'queued',createdAt:new Date().toISOString(),attempts:0}]};
 await writeFile(join(d,'tasks.json'),JSON.stringify(legacy));
 const {MemoryStore}=await import('./memory.mjs');
 const store=new MemoryStore(join(d,'memory.json'));
 const handler=async input=>{await store.add({scope:'global',title:'gated',content:'must not store',approved:input.approved});return {stored:true};};
 const queue=await new TaskQueue(join(d,'tasks.json'),{work:handler}).load();
 // The flag is gone from the loaded task before any run.
 assert.equal('approved' in queue.list()[0].input,false);
 const finished=await queue.runById('legacy-task-1');
 assert.equal(finished.status,'failed');
 assert.match(finished.error,/approval/i);
 assert.equal(store.list().length,0,'gated operation did not execute');
}));

// A directly enqueued task persists its approval in the version 2 queue,
// but the approval is consumed when the task is claimed: it is passed to
// that attempt only. If the attempt fails, a retry after reopening the
// queue must require fresh approval before any side effect.
test('a retry after a failed attempt requires fresh approval',()=>fixture(async d=>{
 const {MemoryStore}=await import('./memory.mjs');
 const store=new MemoryStore(join(d,'memory.json'));
 const seen=[];
 let calls=0;
 const handler=async input=>{
  calls++;
  seen.push(input.approved);
  // The real gate: rejects without approval, so no side effect.
  await store.add({scope:'global',title:'gated-'+calls,content:'attempt '+calls,approved:input.approved});
  if(calls===1)throw new Error('simulated failure after the write');
  return {stored:true};
 };
 const file=join(d,'tasks.json');
 const queue=await new TaskQueue(file,{work:handler}).load();
 const task=await queue.enqueue('work',{approved:true});
 const first=await queue.runById(task.id);
 assert.equal(first.status,'failed');
 assert.match(first.error,/simulated failure/);
 assert.deepEqual(seen,[true],'first attempt received its approval');
 assert.equal(store.list().length,1,'first attempt performed its side effect');
 // Reopen the queue (a fresh instance, as after a restart) and retry:
 // the consumed approval must not be replayed.
 const reopened=await new TaskQueue(file,{work:handler}).load();
 const retried=await reopened.retry(task.id);
 assert.equal(retried.status,'queued');
 const second=await reopened.runById(task.id);
 assert.equal(second.status,'failed');
 assert.match(second.error,/approval/i);
 assert.deepEqual(seen,[true,undefined],'retry received no approval');
 assert.equal(store.list().length,1,'retry performed no side effect');
}));
