import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {startDashboardServer} from '../scripts/omh-dashboard.mjs';
import {operationalReadError, sanitizeDiagnosticPath} from './state-recovery.mjs';
import {TaskQueue} from './task-queue.mjs';
import {TraceJournal} from './trace-journal.mjs';

// Synthetic credential: matches the token patterns redact() already knows
// (sk-… and Bearer …), so it must never appear in any diagnostic output.
const SYNTH_KEY = 'sk-test-abcdefgh12345678';
const SYNTH_BEARER = 'Bearer synth-bearer-token-xyz';
const ADMIN_TOKEN = 'test-admin-token-0123456789abcdef';

async function freePort() {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test('dashboard binds loopback on its default port', async t => {
  const state = await mkdtemp(join(tmpdir(), 'omh-diag-dash-'));
  t.after(() => rm(state, {recursive: true, force: true}));
  const {server} = await startDashboardServer(state);
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.equal(server.address().address, '127.0.0.1');
  assert.equal(server.address().port, 4177);
});

test('live gateway binds loopback on its default port', async t => {
  const root = await mkdtemp(join(tmpdir(), 'omh-diag-live-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const state = join(root, '.omh');
  const port = await freePort();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/omh-live.mjs', import.meta.url))], {
    env: {...process.env, OMH_WORKSPACE: root, OMH_STATE_DIR: state, OMH_LIVE_PORT: String(port), OMH_LIVE_TOKEN: 'live-token-0123456789abcdefghijklmnop'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = new Promise(resolve => child.once('close', resolve));
  try {
    let listening = false;
    for (let i = 0; i < 100; i++) {
      if (stdout.includes(`listening on 127.0.0.1:${port}`)) { listening = true; break; }
      if (child.exitCode !== null) break;
      await delay(100);
    }
    assert.equal(listening, true, 'live gateway did not report loopback listen: ' + stdout + stderr);
    assert.doesNotMatch(stdout, /0\.0\.0\.0/);
    // /health requires the gateway token, like every other endpoint.
    const health = await fetch(`http://127.0.0.1:${port}/health`, {headers: {Authorization: 'Bearer live-token-0123456789abcdefghijklmnop'}});
    assert.equal(health.status, 200);
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exit;
  }
});

test('antigravity bridge binds loopback on its default host', async t => {
  const root = await mkdtemp(join(tmpdir(), 'omh-diag-ag-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const port = await freePort();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/antigravity-bridge.mjs', import.meta.url))], {
    env: {...process.env, ANTIGRAVITY_BRIDGE_PORT: String(port)},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = new Promise(resolve => child.once('close', resolve));
  try {
    let listening = false;
    for (let i = 0; i < 100; i++) {
      if (stdout.includes(`listening on http://127.0.0.1:${port}`) || stderr.includes(`listening on http://127.0.0.1:${port}`)) { listening = true; break; }
      if (child.exitCode !== null) break;
      await delay(100);
    }
    assert.equal(listening, true, 'antigravity bridge did not report loopback listen: ' + stdout + stderr);
    const probe = await fetch(`http://127.0.0.1:${port}/`);
    assert.ok([200, 401, 404].includes(probe.status), 'bridge did not answer on loopback: ' + probe.status);
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exit;
  }
});

test('journal redacts an absolute path and a synthetic credential in a task error', async t => {
  const root = await mkdtemp(join(tmpdir(), 'omh-diag-journal-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const journal = new TraceJournal(join(root, 'audit.jsonl'), {enabled: true});
  const error = `write failed: open ${join(root, 'state.json')} (key ${SYNTH_KEY}, auth ${SYNTH_BEARER})`;
  await journal.record('task.finished', {id: 'task-1', kind: 'workspace.write', status: 'failed', error});
  const raw = await readFile(join(root, 'audit.jsonl'), 'utf8');
  assert.ok(!raw.includes(root), 'journal leaks the absolute workspace path: ' + raw);
  assert.ok(!raw.includes(SYNTH_KEY), 'journal leaks the synthetic credential: ' + raw);
  assert.ok(!raw.includes('synth-bearer-token-xyz'), 'journal leaks the synthetic bearer token: ' + raw);
  assert.ok(raw.includes('state.json'), 'journal should still name the file: ' + raw);
});

test('operationalReadError names only the file and preserves the code', () => {
  const error = operationalReadError('/tmp/omh-diag-xyz/memory.json', {code: 'EACCES'});
  assert.equal(error.message, 'State file memory.json is unreadable (EACCES)');
  assert.equal(error.code, 'EACCES');
  assert.ok(!error.message.includes('/tmp/omh-diag-xyz'));
});

test('sanitizeDiagnosticPath returns the basename only', () => {
  assert.equal(sanitizeDiagnosticPath('/tmp/omh-diag-xyz/memory.json'), 'memory.json');
  assert.equal(sanitizeDiagnosticPath('memory.json'), 'memory.json');
});

test('daemon stderr never carries an absolute path or a credential on a tick failure', async t => {
  const root = await mkdtemp(join(tmpdir(), 'omh-diag-daemon-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const state = join(root, '.omh');
  await mkdir(state, {recursive: true});
  await writeFile(join(root, 'hello.txt'), 'hello');
  // A directory at the journal path makes the append fail with an EISDIR
  // whose message carries the absolute path.
  await mkdir(join(state, 'audit.jsonl'));
  const queue = await new TaskQueue(join(state, 'tasks.json'), {'workspace.read': async () => 'hello'}).load();
  await queue.enqueue('workspace.read', {path: 'hello.txt'});
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/omh-daemon.mjs', import.meta.url))], {
    cwd: root,
    env: {...process.env, OMH_WORKSPACE: root, OMH_STATE_DIR: state, OMH_TICK_MS: '1000', OMH_TRACE: '1'},
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = new Promise(resolve => child.once('close', resolve));
  try {
    let reported = false;
    for (let i = 0; i < 100; i++) {
      if (stderr.includes('OMH daemon:')) { reported = true; break; }
      if (child.exitCode !== null) break;
      await delay(100);
    }
    assert.equal(reported, true, 'daemon did not report the tick failure: ' + stderr);
    assert.ok(!stderr.includes(root), 'daemon stderr leaks the absolute workspace path: ' + stderr);
    assert.ok(!stderr.includes(SYNTH_KEY), 'daemon stderr leaks the synthetic credential: ' + stderr);
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await exit;
  }
});

test('evidence MCP start failure never carries an absolute path or a credential', async t => {
  const root = await mkdtemp(join(tmpdir(), 'omh-diag-evidence-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const state = join(root, '.omh');
  const failing = new Error(`cannot start evidence MCP: open ${join(state, 'evidence.json')} failed (key ${SYNTH_KEY})`);
  const captured = [];
  const originalError = console.error;
  console.error = (...args) => { captured.push(args.map(String).join(' ')); };
  let server;
  try {
    ({server} = await startDashboardServer(state, {
      port: 0,
      evidenceMcp: {start: async () => { throw failing; }, stop: async () => {}},
    }));
  } finally {
    console.error = originalError;
  }
  t.after(() => new Promise(resolve => server.close(resolve)));
  const text = captured.join('\n');
  assert.ok(text.includes('OMH evidence MCP did not start'), 'evidence start failure was not logged: ' + text);
  assert.ok(!text.includes(root), 'evidence start failure leaks the absolute workspace path: ' + text);
  assert.ok(!text.includes(SYNTH_KEY), 'evidence start failure leaks the synthetic credential: ' + text);
});

test('omjb enable failure never carries an absolute path in its 409 body', async t => {
  const root = await mkdtemp(join(tmpdir(), 'omh-diag-omjb-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const state = join(root, '.omh');
  await mkdir(state, {recursive: true});
  // A directory at the evidence config path makes setEvidenceEnabled fail
  // with an EISDIR whose message carries the absolute path.
  const configPath = join(state, 'evidence-config.json');
  await mkdir(configPath);
  const {server} = await startDashboardServer(state, {
    port: 0,
    adminToken: ADMIN_TOKEN,
    evidenceMcp: {configPath, start: async () => ({}), stop: async () => {}},
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const session = await (await fetch(base + '/api/session')).json();
  const response = await fetch(base + '/api/plugins/omjb/enable', {
    method: 'POST',
    headers: {
      Origin: base,
      'x-omh-csrf': session.csrf,
      'x-omh-admin-token': ADMIN_TOKEN,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(response.status, 409);
  const body = await response.text();
  assert.ok(!body.includes(root), 'omjb 409 body leaks the absolute workspace path: ' + body);
  assert.ok(!body.includes(SYNTH_KEY), 'omjb 409 body leaks the synthetic credential: ' + body);
});
