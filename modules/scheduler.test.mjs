import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {Scheduler} from './scheduler.mjs';
import {TaskQueue} from './task-queue.mjs';

// A controllable clock: the scheduler takes a `now` function, so tests can
// pin the time instead of racing the wall clock.
function fakeClock(start) {
  let now = start;
  return {now: () => now, set: value => { now = value; }, advance: ms => { now += ms; }};
}

async function fixture(t, prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, {recursive: true, force: true}));
  return root;
}

test('scheduler add and tick follow a controlled clock', async t => {
  const root = await fixture(t, 'omh-sched-clock-');
  const clock = fakeClock(1000);
  const queue = await new TaskQueue(join(root, 'tasks.json'), {echo: async value => value}).load();
  const scheduler = await new Scheduler(join(root, 'schedules.json'), queue, {now: clock.now}).load();
  const job = await scheduler.add({kind: 'echo', input: {n: 1}, everyMs: 60000});
  assert.equal(job.nextAt, 61000, 'add() must schedule from the controlled clock, not the wall clock');
  assert.equal((await scheduler.tick()).length, 0, 'not due at the add time');
  clock.set(60999);
  assert.equal((await scheduler.tick()).length, 0, 'not due one millisecond early');
  clock.set(61000);
  const [first] = await scheduler.tick();
  assert.equal(first.kind, 'echo');
  assert.equal(first.idempotencyKey, `schedule:${job.id}:61000`);
  // The same tick repeated at the same timestamp must not enqueue again.
  assert.equal((await scheduler.tick()).length, 0, 'same timestamp repeated enqueues a duplicate');
  clock.set(61001);
  assert.equal((await scheduler.tick()).length, 0, 'not due just after the first occurrence');
  clock.set(121000);
  const [second] = await scheduler.tick();
  assert.notEqual(second.id, first.id, 'the next occurrence is a new task');
  assert.equal(second.idempotencyKey, `schedule:${job.id}:121000`);
  assert.equal(queue.list().length, 2, 'queue holds exactly the two occurrences');
});

test('scheduler resume restarts from the controlled clock', async t => {
  const root = await fixture(t, 'omh-sched-resume-');
  const clock = fakeClock(1000);
  const queue = await new TaskQueue(join(root, 'tasks.json'), {echo: async value => value}).load();
  const scheduler = await new Scheduler(join(root, 'schedules.json'), queue, {now: clock.now}).load();
  const job = await scheduler.add({kind: 'echo', input: {n: 1}, everyMs: 60000});
  assert.equal(job.nextAt, 61000);
  await scheduler.pause(job.id);
  clock.set(5000);
  const resumed = await scheduler.resume(job.id);
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.nextAt, 65000, 'resume() must schedule from the controlled clock, not the wall clock');
  clock.set(64999);
  assert.equal((await scheduler.tick()).length, 0);
  clock.set(65000);
  assert.equal((await scheduler.tick()).length, 1);
});

test('a schedule and its delivered occurrence survive a reload', async t => {
  const root = await fixture(t, 'omh-sched-reload-');
  const clock = fakeClock(1000);
  const queue = await new TaskQueue(join(root, 'tasks.json'), {echo: async value => value}).load();
  const scheduler = await new Scheduler(join(root, 'schedules.json'), queue, {now: clock.now}).load();
  const job = await scheduler.add({kind: 'echo', input: {n: 1}, everyMs: 60000});
  clock.set(61000);
  const [first] = await scheduler.tick();
  const reloaded = await new Scheduler(join(root, 'schedules.json'), queue, {now: clock.now}).load();
  const [listed] = reloaded.list();
  assert.equal(listed.id, job.id);
  assert.equal(listed.nextAt, 121000, 'the next occurrence survives the reload');
  assert.equal((await reloaded.tick()).length, 0, 'a reload must not re-deliver the same occurrence');
  assert.equal(queue.list().length, 1, 'queue still holds exactly the one delivered task');
  assert.equal(queue.list()[0].id, first.id);
});

test('two schedulers in separate workspaces never cross-write', async t => {
  const rootA = await fixture(t, 'omh-sched-wa-');
  const rootB = await fixture(t, 'omh-sched-wb-');
  async function workspace(root, label) {
    const queue = await new TaskQueue(join(root, 'tasks.json'), {
      'log.append': async ({line}) => { await writeFile(join(root, 'log.txt'), line + '\n', {flag: 'a'}); return line; },
    }).load();
    const scheduler = await new Scheduler(join(root, 'schedules.json'), queue, {now: () => 1000}).load();
    return {root, queue, scheduler, label};
  }
  const a = await workspace(rootA, 'A');
  const b = await workspace(rootB, 'B');
  const jobA = await a.scheduler.add({kind: 'log.append', input: {line: 'A1'}, everyMs: 60000});
  const jobB = await b.scheduler.add({kind: 'log.append', input: {line: 'B1'}, everyMs: 60000});
  assert.equal((await a.scheduler.tick(61000)).length, 1);
  assert.equal((await b.scheduler.tick(61000)).length, 1);
  // Run each workspace's task and assert the filesystem effect stays local.
  const ranA = await a.queue.runNext();
  const ranB = await b.queue.runNext();
  assert.equal(ranA.status, 'completed');
  assert.equal(ranB.status, 'completed');
  assert.notEqual(ranA.id, ranB.id);
  assert.equal(await readFile(join(rootA, 'log.txt'), 'utf8'), 'A1\n');
  assert.equal(await readFile(join(rootB, 'log.txt'), 'utf8'), 'B1\n');
  assert.equal(a.queue.list().length, 1);
  assert.equal(b.queue.list().length, 1);
  assert.equal(a.queue.list()[0].idempotencyKey, `schedule:${jobA.id}:61000`);
  assert.equal(b.queue.list()[0].idempotencyKey, `schedule:${jobB.id}:61000`);
  assert.ok(!a.queue.list()[0].idempotencyKey.includes(jobB.id), 'workspace A must not hold workspace B tasks');
  assert.ok(!b.queue.list()[0].idempotencyKey.includes(jobA.id), 'workspace B must not hold workspace A tasks');
});

test('a real daemon restart executes each scheduled task exactly once', async t => {
  const root = await fixture(t, 'omh-sched-daemon-');
  const state = join(root, '.omh');
  await mkdir(state, {recursive: true});
  await writeFile(join(root, 'source.txt'), 'hello');
  // Set up with stub handlers: a scheduled workspace.read (no approval
  // needed) made due now, and a directly enqueued workspace.write whose
  // approval is granted at enqueue time by this test acting as the human.
  const queue = await new TaskQueue(join(state, 'tasks.json'), {
    'workspace.read': async () => 'hello',
    'workspace.write': async () => ({path: 'result.txt'}),
  }).load();
  const scheduler = await new Scheduler(join(state, 'schedules.json'), queue).load();
  const job = await scheduler.add({kind: 'workspace.read', input: {path: 'source.txt'}, everyMs: 60000});
  const [readTask] = await scheduler.tick(job.nextAt);
  assert.equal(readTask.kind, 'workspace.read');
  const writeTask = await queue.enqueue('workspace.write', {path: 'result.txt', content: 'done', approved: true});
  const daemonPath = fileURLToPath(new URL('../scripts/omh-daemon.mjs', import.meta.url));
  function startDaemon() {
    const child = spawn(process.execPath, [daemonPath], {
      cwd: root,
      env: {...process.env, OMH_WORKSPACE: root, OMH_STATE_DIR: state, OMH_TICK_MS: '1000', OMH_TRACE: '1'},
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    return {child, stderr: () => stderr};
  }
  async function waitForTasks(ids, label) {
    for (let i = 0; i < 50; i++) {
      const tasks = await new TaskQueue(join(state, 'tasks.json')).load().then(q => q.list());
      const found = ids.map(id => tasks.find(task => task.id === id));
      if (found.every(task => task && task.status === 'completed')) return tasks;
      await delay(200);
    }
    throw new Error('daemon did not complete ' + label);
  }
  const first = startDaemon();
  const exit1 = new Promise(resolve => first.child.once('close', resolve));
  try {
    const tasks = await waitForTasks([readTask.id, writeTask.id], 'both tasks');
    assert.equal(tasks.length, 2, 'daemon must not duplicate tasks');
    assert.equal(await readFile(join(root, 'result.txt'), 'utf8'), 'done');
    assert.equal(first.stderr(), '', 'daemon reported an error: ' + first.stderr());
  } finally {
    if (first.child.exitCode === null) first.child.kill('SIGTERM');
    await exit1;
  }
  // Enqueue a fresh read after the first daemon exits, so the replacement
  // daemon has new work to prove it is running. The two original tasks
  // must still have exactly one attempt each: the replacement daemon must
  // complete the fresh read without re-executing them. That is what makes
  // this restart test conclusive instead of merely showing a quiet idle.
  const freshRead = await queue.enqueue('workspace.read', {path: 'source.txt'});
  const second = startDaemon();
  const exit2 = new Promise(resolve => second.child.once('close', resolve));
  try {
    const tasks = await waitForTasks([freshRead.id], 'the fresh read');
    const read = tasks.find(task => task.id === readTask.id);
    const write = tasks.find(task => task.id === writeTask.id);
    const fresh = tasks.find(task => task.id === freshRead.id);
    assert.equal(tasks.length, 3, 'restart must not enqueue duplicates');
    assert.equal(fresh.status, 'completed', 'the replacement daemon must complete the fresh read');
    assert.equal(fresh.attempts, 1, 'the fresh read must run exactly once');
    assert.equal(read.status, 'completed');
    assert.equal(read.attempts, 1, 'the original read must not be re-executed by the replacement daemon');
    assert.equal(write.status, 'completed');
    assert.equal(write.attempts, 1, 'the original write must not be re-executed by the replacement daemon');
    assert.equal(await readFile(join(root, 'result.txt'), 'utf8'), 'done');
    const schedules = await new Scheduler(join(state, 'schedules.json'), queue).load().then(s => s.list());
    assert.equal(schedules.length, 1);
    assert.ok(schedules[0].nextAt > Date.now(), 'the next occurrence is still in the future after restart');
    assert.equal(second.stderr(), '', 'restarted daemon reported an error: ' + second.stderr());
  } finally {
    if (second.child.exitCode === null) second.child.kill('SIGTERM');
    await exit2;
  }
});
