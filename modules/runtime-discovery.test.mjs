import test from 'node:test';
import assert from 'node:assert/strict';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';

test('native discovery is authenticated, loopback-only and read-only', async t => {
  const discoveryToken = 'fixture-discovery-token-'.repeat(2);
  const server = await createDashboardServer('.', {discoveryToken});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = {Authorization: 'Bearer ' + discoveryToken};
  for (const [path, options, status, expected] of [
    ['ready', {}, 401, {error: {code: 'unauthorized'}}],
    ['ready', {headers}, 200, {version: 1, dashboardReady: true}],
    ['capabilities', {headers}, 200, {version: 1, operations: ['ready', 'capabilities'], transport: 'loopback'}],
    ['capabilities', {headers, method: 'POST'}, 405, {error: {code: 'method_not_allowed'}}],
    ['other', {headers}, 404, {error: {code: 'unknown_operation'}}],
  ]) {
    const response = await fetch(base + '/api/v1/' + path, options);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), expected);
  }
  const foreign = await fetch(base + '/api/v1/ready', {headers: {...headers, 'Sec-Fetch-Site': 'cross-site'}});
  assert.equal(foreign.status, 403);
  await assert.rejects(createDashboardServer('.', {discoveryToken: ''}), /at least 32 bytes/);
});
