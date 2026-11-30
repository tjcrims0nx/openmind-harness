import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {TaskQueue} from './task-queue.mjs';
test('enqueue, execute, persist and reload',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const file=join(d,'queue.json');const q=await new TaskQueue(file,{echo:async x=>x}).load();await q.enqueue('echo',{a:1});assert.equal((await q.runNext()).status,'completed');const next=await new TaskQueue(file,{echo:async x=>x}).load();assert.deepEqual(next.list()[0].result,{a:1});}finally{await rm(d,{recursive:true,force:true});}});
test('reject unregistered tasks',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const q=await new TaskQueue(join(d,'q.json')).load();await assert.rejects(q.enqueue('shell',{command:'rm -rf /'}),TypeError);}finally{await rm(d,{recursive:true,force:true});}});
test('failure captured',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const q=await new TaskQueue(join(d,'q.json'),{fail:async()=>{throw Error('bad')}}).load();await q.enqueue('fail');assert.equal((await q.runNext()).status,'failed');}finally{await rm(d,{recursive:true,force:true});}});
test('interrupted running task recovered',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const f=join(d,'q.json');await writeFile(f,JSON.stringify({tasks:[{id:'a',kind:'echo',status:'running',input:{a:1}}]}));const q=await new TaskQueue(f,{echo:async x=>x}).load();assert.equal(q.list()[0].status,'queued');}finally{await rm(d,{recursive:true,force:true});}});

test('crash recovery persists exhausted and unconfirmed cancellation failures', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-recovery-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 // Seeded past the 60-minute abandoned threshold, so these legacy tasks
 // (no worker pid) are reclaimed via the long-stop.
 const startedAt = new Date(Date.now() - 61 * 60_000).toISOString();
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

test('fresh active task is never reclaimed', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 const startedAt = new Date().toISOString();
 await writeFile(file, JSON.stringify({version: 1, tasks: [{
  id: 'active', kind: 'read', status: 'running', attempts: 1, startedAt, input: {},
 }]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 assert.equal(queue.list()[0].status, 'running');
 assert.equal(await queue.runNext(), null);
 assert.equal(calls, 0);
 const {tasks} = JSON.parse(await readFile(file, 'utf8'));
 assert.equal(tasks[0].status, 'running');
});

test('long-running active task beyond the stale threshold is not duplicated', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 const old = new Date(Date.now() - 16 * 60_000).toISOString();
 const now = new Date().toISOString();
 await writeFile(file, JSON.stringify({version: 1, tasks: [{
  id: 'long-running', kind: 'read', status: 'running', attempts: 1,
  startedAt: old, lastSeenAt: now, input: {},
 }]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 assert.equal(queue.list()[0].status, 'running');
 assert.equal(await queue.runNext(), null);
 assert.equal(calls, 0);
 const {tasks} = JSON.parse(await readFile(file, 'utf8'));
 assert.equal(tasks[0].status, 'running');
 assert.equal(tasks[0].lastSeenAt, now);
});

test('genuinely interrupted task recovers with a stale lease or no lease', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 // Seeded past the 60-minute abandoned threshold, so these legacy tasks
 // (no worker pid) are reclaimed via the long-stop.
 const old = new Date(Date.now() - 61 * 60_000).toISOString();
 await writeFile(file, JSON.stringify({version: 1, tasks: [
  {id: 'stale-lease', kind: 'read', status: 'running', attempts: 1, startedAt: old, lastSeenAt: old, input: {}},
  {id: 'no-lease', kind: 'read', status: 'running', attempts: 1, startedAt: old, input: {}},
 ]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 assert.deepEqual(queue.list().map(x => x.status), ['queued', 'queued']);
 const first = await queue.runNext();
 assert.equal(first.id, 'stale-lease');
 assert.equal(first.status, 'completed');
 const second = await queue.runNext();
 assert.equal(second.id, 'no-lease');
 assert.equal(second.status, 'completed');
 assert.equal(calls, 2);
});

test('running handler refreshes its lease while it executes', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 let release;
 const gate = new Promise(resolve => { release = resolve; });
 let calls = 0;
 const queue = new TaskQueue(file, {slow: async () => { ++calls; await gate; return 'done'; }}, {leaseRefreshMs: 50});
 await queue.load();
 await queue.enqueue('slow', {});
 const running = queue.runNext();
 let firstSeen;
 for (let i = 0; i < 100; i++) {
  const {tasks} = JSON.parse(await readFile(file, 'utf8'));
  if (tasks[0]?.status === 'running' && tasks[0].lastSeenAt) { firstSeen = tasks[0].lastSeenAt; break; }
  await delay(50);
 }
 assert.ok(firstSeen, 'task was claimed with a lease');
 let advanced = false;
 for (let i = 0; i < 100; i++) {
  const {tasks} = JSON.parse(await readFile(file, 'utf8'));
  if (tasks[0]?.lastSeenAt && tasks[0].lastSeenAt > firstSeen) { advanced = true; break; }
  await delay(50);
 }
 assert.equal(advanced, true, 'lease did not advance while the handler ran');
 let secondCalls = 0;
 const other = new TaskQueue(file, {slow: async () => ++secondCalls}, {leaseRefreshMs: 50});
 await other.load();
 assert.equal(other.list()[0].status, 'running');
 assert.equal(await other.runNext(), null);
 assert.equal(secondCalls, 0);
 release();
 const done = await running;
 assert.equal(done.status, 'completed');
 assert.equal(done.result, 'done');
 assert.equal(calls, 1);
 assert.equal(secondCalls, 0);
});

test('stale lease with a live worker is never reclaimed', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 const old = new Date(Date.now() - 16 * 60_000).toISOString();
 // The owning worker is this test process itself, so it is alive even though
 // its lease went stale (as it would if its event loop were blocked).
 await writeFile(file, JSON.stringify({version: 1, tasks: [{
  id: 'blocked-worker', kind: 'read', status: 'running', attempts: 1,
  startedAt: old, lastSeenAt: old, workerPid: process.pid, input: {},
 }]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 assert.equal(queue.list()[0].status, 'running');
 assert.equal(await queue.runNext(), null);
 assert.equal(calls, 0);
 const {tasks} = JSON.parse(await readFile(file, 'utf8'));
 assert.equal(tasks[0].status, 'running');
 assert.equal(tasks[0].workerPid, process.pid);
});

test('stale lease with a dead worker is reclaimed', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 const old = new Date(Date.now() - 16 * 60_000).toISOString();
 // A pid that is guaranteed dead: spawn a process and wait for it to exit.
 const dead = spawn(process.execPath, ['--version']);
 const deadPid = dead.pid;
 await new Promise(resolve => dead.on('exit', resolve));
 assert.throws(() => process.kill(deadPid, 0), {code: 'ESRCH'});
 await writeFile(file, JSON.stringify({version: 1, tasks: [
  {id: 'dead-worker', kind: 'read', status: 'running', attempts: 1, startedAt: old, lastSeenAt: old, workerPid: deadPid, input: {}},
  {id: 'dead-worker-exhausted', kind: 'read', status: 'running', attempts: 3, startedAt: old, lastSeenAt: old, workerPid: deadPid, input: {}},
 ]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 assert.deepEqual(queue.list().map(x => x.status), ['queued', 'failed']);
 const first = await queue.runNext();
 assert.equal(first.id, 'dead-worker');
 assert.equal(first.status, 'completed');
 assert.equal(first.attempts, 2);
 assert.equal(await queue.runNext(), null);
 assert.equal(calls, 1);
 const {tasks} = JSON.parse(await readFile(file, 'utf8'));
 assert.equal(tasks.find(x => x.id === 'dead-worker-exhausted').status, 'failed');
 assert.match(tasks.find(x => x.id === 'dead-worker-exhausted').error, /attempt limit/i);
});

test('stale lease without a worker pid is reclaimed', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 // Seeded past the 60-minute abandoned threshold, so this legacy task
 // (no worker pid) is reclaimed via the long-stop.
 const old = new Date(Date.now() - 61 * 60_000).toISOString();
 // Tasks written before the worker-pid guard existed carry no workerPid;
 // they fall back to the abandoned threshold for recovery.
 await writeFile(file, JSON.stringify({version: 1, tasks: [{
  id: 'legacy', kind: 'read', status: 'running', attempts: 1,
  startedAt: old, lastSeenAt: old, input: {},
 }]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 assert.equal(queue.list()[0].status, 'queued');
 const result = await queue.runNext();
 assert.equal(result.id, 'legacy');
 assert.equal(result.status, 'completed');
 assert.equal(calls, 1);
});

test('legacy task without a worker pid waits for the abandoned threshold', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 const recent = new Date(Date.now() - 20 * 60_000).toISOString();
 const abandoned = new Date(Date.now() - 61 * 60_000).toISOString();
 await writeFile(file, JSON.stringify({version: 1, tasks: [
  {id: 'legacy-recent', kind: 'read', status: 'running', attempts: 1, startedAt: recent, lastSeenAt: recent, input: {}},
  {id: 'legacy-abandoned', kind: 'read', status: 'running', attempts: 1, startedAt: abandoned, lastSeenAt: abandoned, input: {}},
 ]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 // A legacy task whose lease has been quiet for 20 minutes is not yet
 // abandoned: without a worker pid there is no liveness signal, so it waits
 // until the 60-minute abandoned threshold.
 assert.equal(queue.list().find(x => x.id === 'legacy-recent').status, 'running');
 // A legacy task quiet for 61 minutes is abandoned and is reclaimed.
 assert.equal(queue.list().find(x => x.id === 'legacy-abandoned').status, 'queued');
 const result = await queue.runNext();
 assert.equal(result.id, 'legacy-abandoned');
 assert.equal(result.status, 'completed');
 assert.equal(await queue.runNext(), null);
 assert.equal(calls, 1);
});

test('live worker pid does not prevent recovery past the abandoned threshold', async t => {
 const dir = await mkdtemp(join(tmpdir(), 'omh-lease-'));
 t.after(() => rm(dir, {recursive: true, force: true}));
 const file = join(dir, 'tasks.json');
 const abandoned = new Date(Date.now() - 61 * 60_000).toISOString();
 // The worker pid is this live test process, but the lease has been quiet
 // for over an hour: a healthy worker refreshes every 60s, so this worker
 // is not making progress (dead, stuck, or its pid was reused). The
 // abandoned long-stop reclaims it.
 await writeFile(file, JSON.stringify({version: 1, tasks: [{
  id: 'reused-pid', kind: 'read', status: 'running', attempts: 1,
  startedAt: abandoned, lastSeenAt: abandoned, workerPid: process.pid, input: {},
 }]}));
 let calls = 0;
 const queue = new TaskQueue(file, {read: async () => ++calls});
 await queue.load();
 assert.equal(queue.list()[0].status, 'queued');
 const result = await queue.runNext();
 assert.equal(result.id, 'reused-pid');
 assert.equal(result.status, 'completed');
 assert.equal(calls, 1);
});
