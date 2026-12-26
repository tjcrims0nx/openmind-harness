// Run directly beside this bridge-sdk package.json. No listening socket, tools or provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, realpathSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const graphs = {
  candidate: ['1a36b0c37c4af37677f50bbdfdbd11975f5afd97', '1.32.0', '4.13.28', '2.1.6'],
  stock: ['34d1907584fe299c56336a35cdf572fefe7430fd', '1.29.0', '4.13.24', '1.19.19'],
};
const profile = process.env.OMH_SMOKE_GRAPH ?? 'candidate';
assert.ok(Object.hasOwn(graphs, profile), 'expected candidate or stock graph');
const [blob, ...versions] = graphs[profile];
const dir = dirname(fileURLToPath(import.meta.url));
const lock = readFileSync(join(dir, 'package-lock.json'));
assert.equal(createHash('sha1').update('blob ' + lock.length + '\0').update(lock).digest('hex'), blob,
  'wrong bridge lockfile for ' + profile);
const records = JSON.parse(lock).packages;
const roots = [
  ['@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/client/index.js'],
  ['hono', 'hono'],
  ['@hono/node-server', '@hono/node-server'],
];
for (const [i, [name, entry]] of roots.entries()) {
  const root = realpathSync(join(dir, 'node_modules', name));
  const resolved = realpathSync(fileURLToPath(import.meta.resolve(entry)));
  assert.ok(resolved.startsWith(root + (process.platform === 'win32' ? '\\' : '/')), 'wrong import root: ' + name);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json')));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, versions[i], 'wrong installed ' + name);
  assert.equal(records['node_modules/' + name].version, versions[i], 'wrong locked ' + name);
}

const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
const { Hono } = await import('hono');
const { getRequestListener } = await import('@hono/node-server');

test(profile + ': in-memory SDK initialization and ping', { timeout: 5000 }, async () => {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fixture-client', version: '1' });
  const server = new Server({ name: 'fixture-server', version: '1' }, { capabilities: {} });
  try {
    await server.connect(st);
    await client.connect(ct);
    assert.deepEqual(client.getServerVersion(), { name: 'fixture-server', version: '1' });
    assert.deepEqual(await client.ping(), {});
  } finally {
    const results = await Promise.allSettled([client.close(), server.close()]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
});

test(profile + ': Node HTTP listener dispatches normal GET through Hono', { timeout: 5000 }, async () => {
  const app = new Hono();
  const data = '{"ready":true}';
  let calls = 0;
  app.get('/health', c => {
    calls += 1;
    return c.body(data, 200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) });
  });
  const chunks = [];
  // Actual Node incoming/outgoing HTTP classes over an in-memory byte sink. No TCP.
  const wire = new Duplex({ read() {}, write(chunk, _enc, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
  const req = new IncomingMessage(wire);
  req.method = 'GET'; req.url = '/health'; req.headers = { host: 'fixture.invalid' };
  req.rawHeaders = ['Host', 'fixture.invalid'];
  req.httpVersion = '1.1'; req.httpVersionMajor = 1; req.httpVersionMinor = 1;
  const res = new ServerResponse(req);
  res.assignSocket(wire);
  try {
    const complete = once(res, 'finish');
    const globalPair = [globalThis.Request, globalThis.Response];
    const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
    assert.deepEqual([globalThis.Request, globalThis.Response], globalPair);
    await Promise.all([listener(req, res), complete]);
    const response = Buffer.concat(chunks).toString('utf8');
    const end = response.indexOf('\r\n\r\n');
    assert.notEqual(end, -1);
    assert.match(response.slice(0, end), /^HTTP\/1\.1 200 OK\r\n/i);
    assert.match(response.slice(0, end), /^content-type:\s*application\/json\b/im);
    assert.deepEqual(JSON.parse(response.slice(end + 4)), { ready: true });
    assert.equal(calls, 1);
  } finally {
    wire.destroy();
  }
});
