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
test('a cancelled task whose handler then errors is recorded as cancelled',()=>fixture(async d=>{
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
 assert.equal(finished.error,undefined);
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

// Same boundary for workflows: a step input must not carry a stored
// approval into the queue.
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
