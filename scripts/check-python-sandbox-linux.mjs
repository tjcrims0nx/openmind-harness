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
  const resources = await executeIsolatedPython([
    'import errno, os, resource, subprocess, threading',
    'for launch in (os.fork, lambda: subprocess.run(["/usr/bin/python3", "-c", "pass"], check=True)):',
    '    try:',
    '        launch()',
    '    except OSError as error:',
    '        assert error.errno == errno.EPERM, error',
    '    else:',
    '        raise AssertionError("a second process was permitted")',
    'try:',
    '    threading.Thread(target=lambda: None).start()',
    'except RuntimeError:',
    '    pass',
    'else:',
    '    raise AssertionError("a second thread was permitted")',
    'for resource_id, cap in ((resource.RLIMIT_AS, 512 * 1024 * 1024), (resource.RLIMIT_CPU, 5)):',
    '    assert resource.getrlimit(resource_id) == (cap, cap)',
    '    try:',
    '        resource.setrlimit(resource_id, (cap + 1, cap + 1))',
    '    except (OSError, ValueError):',
    '        pass',
    '    else:',
    '        raise AssertionError("the hard resource limit was raised")',
    'assert os.statvfs("/tmp").f_blocks * os.statvfs("/tmp").f_frsize <= 16 * 1024 * 1024',
    'print("single process and fixed limits")'
  ].join('\n'));
  assert.equal(resources.stdout.trim(), 'single process and fixed limits');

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
