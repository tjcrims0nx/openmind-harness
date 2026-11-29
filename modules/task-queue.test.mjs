import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskQueue} from './task-queue.mjs';
test('enqueue, execute, persist and reload',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const file=join(d,'queue.json');const q=await new TaskQueue(file,{echo:async x=>x}).load();await q.enqueue('echo',{a:1});assert.equal((await q.runNext()).status,'completed');const next=await new TaskQueue(file,{echo:async x=>x}).load();assert.deepEqual(next.list()[0].result,{a:1});}finally{await rm(d,{recursive:true,force:true});}});
test('reject unregistered tasks',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const q=await new TaskQueue(join(d,'q.json')).load();await assert.rejects(q.enqueue('shell',{command:'rm -rf /'}),TypeError);}finally{await rm(d,{recursive:true,force:true});}});
test('failure captured',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const q=await new TaskQueue(join(d,'q.json'),{fail:async()=>{throw Error('bad')}}).load();await q.enqueue('fail');assert.equal((await q.runNext()).status,'failed');}finally{await rm(d,{recursive:true,force:true});}});
test('interrupted running task recovered',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const f=join(d,'q.json');await writeFile(f,JSON.stringify({tasks:[{id:'a',kind:'echo',status:'running',input:{a:1}}]}));const q=await new TaskQueue(f,{echo:async x=>x}).load();assert.equal(q.list()[0].status,'queued');}finally{await rm(d,{recursive:true,force:true});}});

test('crash recovery persists exhausted and unconfirmed cancellation failures', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-recovery-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 const startedAt = new Date(Date.now() - 16 * 60_000).toISOString();
 const interrupted = {kind: 'read', status: 'running', startedAt, input: {}};
 await writeFile(file, JSON.stringify({version: 1, tasks: [
  {...interrupted, id: 'exhausted', attempts: 3},
  {...interrupted, id: 'cancelled-in-flight', attempts: 1, cancelRequestedAt: startedAt},
  {...interrupted, id: 'recoverable', attempts: 2},
 ]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 const result = await queue.runNext();
 assert.equal(result.id, 'recoverable');
 assert.equal(result.status, 'completed');
 assert.equal(result.attempts, 3);
 assert.equal(await queue.runNext(), null);
 assert.equal(calls, 1);
 const {tasks} = JSON.parse(await readFile(file, 'utf8'));
 assert.equal(tasks[0].status, 'failed');
 assert.match(tasks[0].error, /attempt limit/i);
 assert.equal(tasks[1].status, 'failed');
 assert.match(tasks[1].error, /confirming cancellation/);
 for (const task of tasks) assert.ok(Number.isFinite(Date.parse(task.finishedAt)));
});

test('worker durably records recovery even when no task is runnable', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-recovery-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 await writeFile(file, JSON.stringify({tasks: [{
  id: 'stopped', kind: 'read', status: 'running', attempts: 1,
  startedAt: '2020-01-01T00:00:00Z', cancelRequestedAt: '2020-01-01T00:01:00Z',
 }]}));
 assert.equal(await new TaskQueue(file).runNext(), null);
 const {tasks: [task]} = JSON.parse(await readFile(file, 'utf8'));
 assert.equal(task.status, 'failed');
 assert.ok(Number.isFinite(Date.parse(task.finishedAt)));
});
