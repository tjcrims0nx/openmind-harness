import assert from 'node:assert/strict';
import {access, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {makeHandlers} from '../modules/queue-handlers.mjs';
import {runSandbox} from '../modules/sandbox.mjs';
import {TaskQueue} from '../modules/task-queue.mjs';

const workspace = await mkdtemp(join(tmpdir(), 'omh-sandbox-'));
const privateRoot = await mkdtemp(join(tmpdir(), 'omh-host-'));
const secretFile = join(privateRoot, 'private.txt');

try {
  await writeFile(secretFile, 'host fixture');
  const isolated = await runSandbox({
    workspace,
    command: 'python3',
    args: ['-c', `
import os
import sys
from pathlib import Path

assert Path.cwd() == Path('/workspace')
assert not Path('/etc/passwd').exists()
assert not Path(sys.argv[1]).exists()
assert not Path('/proc', sys.argv[2]).exists()
assert 'OMH_SANDBOX_HOST_FIXTURE' not in os.environ
assert len(Path('/proc/net/route').read_text().splitlines()) == 1
interfaces = Path('/proc/net/dev').read_text().splitlines()[2:]
assert [line.split(':')[0].strip() for line in interfaces] == ['lo']
Path('/workspace/result.txt').write_text('isolated')
`, secretFile, String(process.pid)],
  });
  assert.equal(isolated.exitCode, 0, isolated.stderr);
  assert.equal(await readFile(join(workspace, 'result.txt'), 'utf8'), 'isolated');
  const exit = await runSandbox({workspace, command: 'sh', args: ['-c', 'exit 7']});
  assert.equal(exit.exitCode, 7);
  const timed = await runSandbox({workspace, command: 'sh', args: ['-c', 'exec sleep 10'], timeoutMs: 500});
  assert.equal(timed.timedOut, true);
  const overflow = await runSandbox({
    workspace, command: 'sh', args: ['-c', 'exec yes'], maxOutputBytes: 1024,
  });
  assert.equal(overflow.outputTruncated, true);
  assert.ok(Buffer.byteLength(overflow.stdout) + Buffer.byteLength(overflow.stderr) <= 1024);
  await assert.rejects(runSandbox({workspace, command: 'bash'}), /not allowed/);
  console.log('Bubblewrap verified workspace writes, private host paths, process/network namespaces, exit status, timeout, and output limits.');

  // Pin four jobs at a file barrier. A fifth request must fail before its
  // command executes. Inspect the live kernel controllers for all four.
  const waiting=Array.from({length:4},(_,i)=>runSandbox({workspace,command:'sh',args:['-c',
    'echo ready > ready'+i+'; while [ ! -e release ]; do sleep .1; done'],timeoutMs:20000}));
  try{
    for(let i=0;i<4;i++){
      let ready=false;
      for(let t=0;t<100&&!ready;t++){ready=await access(join(workspace,'ready'+i)).then(()=>true,()=>false);if(!ready)await delay(50);}
      assert.ok(ready);
    }
    const pool=process.env.OMH_CGROUP_ROOT;
    const control=async(dir,key)=>(await readFile(join(dir,key),'utf8')).trim();
    assert.equal(await control(pool,'memory.max'),'536870912');
    assert.equal(await control(pool,'cpu.max'),'100000 100000');
    assert.equal(await control(pool,'pids.max'),'64');
    for(let i=0;i<4;i++){
      const leaf=join(pool,'job-'+i);
      assert.ok(+(await control(leaf,'pids.current'))>=2);
      assert.equal(await control(leaf,'memory.max'),'134217728');
    }
    await assert.rejects(runSandbox({workspace,command:'sh',args:['-c','touch fifth']}),/concurrency/);
    await assert.rejects(access(join(workspace,'fifth')));
  }finally{
    await writeFile(join(workspace,'release'),'go');
    for(const r of await Promise.all(waiting))assert.equal(r.exitCode,0,r.stderr);
  }
  const oomCount=async()=>Number((await readFile(join(process.env.OMH_CGROUP_ROOT,'memory.events'),'utf8')).match(/^oom_kill (\d+)$/m)[1]);
  const before=await oomCount();
  const memory=await runSandbox({workspace,command:'python3',args:['-c',`
import subprocess, sys
a = bytearray(80 * 1024 * 1024)
subprocess.run([sys.executable, '-c', 'a = bytearray(80 * 1024 * 1024)'], check=True)
`]});
  assert.ok(memory.exitCode!==0||memory.signal);
  assert.ok(await oomCount()>before,'kernel must attribute a memory-limit kill to the execution pool');
  console.log('Real cgroup counters, aggregate admission and multi-process memory enforcement passed.');

  const file = join(workspace, '.omh', 'tasks.json');
  const worker = new TaskQueue(file, makeHandlers(workspace));
  const client = new TaskQueue(file);
  const failed = await worker.enqueue('sandbox.exec', {
    command: 'sh', args: ['-c', 'exit 7'], approved: true,
  });
  await worker.approveExecution(failed.id,(await worker.reviewExecution(failed.id)).binding);
  assert.match((await worker.runById(failed.id)).error, /exited with code 7/);
  const task = await worker.enqueue('sandbox.exec', {
    command: 'sh', args: ['-c', 'while true; do echo running >> heartbeat; sleep 0.05; done'],
    approved: true, timeoutMs: 8000, workspaceId: 'cancel',
  });
  await worker.approveExecution(task.id,(await worker.reviewExecution(task.id)).binding);
  const running = worker.runById(task.id);
  const sandbox = join(workspace, '.omh', 'sandboxes', 'cancel');
  try {
    let started = false;
    for (let attempt = 0; attempt < 40 && !started; attempt++) {
      started = await access(join(sandbox, 'heartbeat')).then(() => true, () => false);
      if (!started) await delay(50);
    }
    assert.equal(started, true);
    const requested = await client.cancel(task.id);
    assert.equal(requested.status, 'running');
    assert.ok(requested.cancelRequestedAt);
    assert.equal((await running).status, 'cancelled');
    const heartbeat = await readFile(join(sandbox, 'heartbeat'), 'utf8');
    await delay(300);
    assert.equal(await readFile(join(sandbox, 'heartbeat'), 'utf8'), heartbeat);
    console.log('The queue cancelled a running Bubblewrap task after the sandbox process closed.');
  } finally {
    await running;
  }
} finally {
  await rm(workspace, {recursive: true, force: true});
  await rm(privateRoot, {recursive: true, force: true});
}

// Ubuntu 22.04 ships Bubblewrap 0.6.1. Verify that Python refuses to
// run on this legacy runtime; the dedicated Ubuntu 24.04 CI job runs
// every positive and negative Python isolation assertion.
const { spawnSync } = await import('node:child_process');
const version = spawnSync('/usr/bin/bwrap', ['--version'], { encoding: 'utf8' });
assert.equal(version.status, 0);
assert.match(version.stdout, /\b0\.6\.1\b/, 'Legacy sandbox CI runtime changed; review this compatibility check');
const { executeIsolatedPython } = await import('../modules/python-sandbox.mjs');
await assert.rejects(executeIsolatedPython('raise AssertionError("must never execute")'),
  /Bubblewrap lacks required isolation options/);
console.log('Legacy Bubblewrap rejected by Python sandbox as required.');
