// Run on a Linux runner with real bubblewrap, prlimit and Python installed.
// Missing isolation is a test failure, never a skip.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeIsolatedPython } from '../modules/python-sandbox.mjs';

assert.equal(process.platform, 'linux');
const root = await mkdtemp(join(tmpdir(), 'omh-python-check-'));
const secret = join(root, 'private.txt');
await writeFile(secret, 'host-only');
const server = createServer(socket => socket.end('host-only'));
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const result = await executeIsolatedPython([
    'import os, socket',
    'assert not os.path.exists(' + JSON.stringify(secret) + ')',
    'assert not os.path.exists("/home")',
    'assert not os.environ.get("OPENAI_API_KEY")',
    'try:',
    '    socket.create_connection(("127.0.0.1", ' + server.address().port + '), timeout=1)',
    'except OSError:',
    '    pass',
    'else:',
    '    raise AssertionError("host network reachable")',
    'print(sum([1, 2, 3]))'
  ].join('\n'));
  assert.equal(result.stdout.trim(), '6');
  await assert.rejects(executeIsolatedPython('print("x" * 300000)'), /output limit/);
  const controller = new AbortController();
  const execution = executeIsolatedPython('import time; time.sleep(30)', { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 500);
  try {
    await assert.rejects(execution, /cancelled/);
  } finally {
    clearTimeout(timer);
  }
  console.log('Real Linux Python isolation smoke checks passed');
} finally {
  server.close();
  await rm(root, { recursive: true, force: true });
}
