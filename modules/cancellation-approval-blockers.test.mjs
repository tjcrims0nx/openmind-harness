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

// A cancellation requested while a task runs must take effect even when
// the handler ignores the abort signal and finishes anyway. The outcome
// is cancellation, not completion, and no result is recorded.
test('a cancelled task whose handler finishes anyway is recorded as cancelled',()=>fixture(async d=>{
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
 assert.equal(finished.status,'cancelled');
 assert.equal(finished.result,undefined);
 assert.equal(finished.error,undefined);
}));

// Cancellation takes precedence over a handler error too: when the
// operator asked to stop, the outcome is cancellation, not failure.
// But the handler's error is preserved as evidence: an error on a
// cancelled task means the stop was not confirmed (for example an
// unconfirmed abort), and reporting a clean cancellation while
// discarding that evidence would hide a failed stop.
test('a cancelled task whose handler then errors is recorded as cancelled with the error preserved',()=>fixture(async d=>{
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
 assert.equal(finished.status,'cancelled');
 assert.equal(finished.result,undefined);
 assert.ok(finished.error,'handler error is preserved as evidence of an unconfirmed stop');
 assert.match(finished.error,/handler failed/);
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
