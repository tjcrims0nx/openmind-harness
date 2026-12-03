import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveBridge} from '../scripts/omh-live.mjs';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';

for (const service of ['dashboard', 'gateway']) test(service + ' discovery is authenticated and read-only', async t => {
  const discoveryToken = 'fixture-discovery-token-'.repeat(2);
  const server = service === 'dashboard'
    ? await createDashboardServer('.', {discoveryToken})
    : createLiveBridge({discoveryToken, token: 'separate-gateway-token-'.repeat(2)});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = {Authorization: 'Bearer ' + discoveryToken};
  for (const [path, options, status, expected] of [
    ['ready', {}, 401, {error: {code: 'unauthorized'}}],
    ['ready', {headers}, 200, {version: 1, service, ready: true}],
    ['ready', {headers:{Authorization:'bEaReR  '+discoveryToken}}, 200, {version: 1, service, ready: true}],
    ['ready', {headers:{Authorization:'Bearer '+discoveryToken.toUpperCase()}}, 401, {error:{code:'unauthorized'}}],
    ['ready', {headers:{Authorization:discoveryToken}}, 401, {error:{code:'unauthorized'}}],
    ['capabilities', {headers}, 200, {version: 1, operations: ['ready', 'capabilities']}],
    ['capabilities', {headers, method: 'POST'}, 405, {error: {code: 'method_not_allowed'}}],
    ['other', {headers}, 404, {error: {code: 'unknown_operation'}}],
  ]) {
    const response = await fetch(base + '/api/v1/' + path, options);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), expected);
    if(status===401)assert.equal(response.headers.get('www-authenticate'),'Bearer realm="omh-discovery"');
    if(status===405)assert.equal(response.headers.get('allow'),'GET');
  }
  const foreign = await fetch(base + '/api/v1/ready', {headers: {...headers, 'Sec-Fetch-Site': 'cross-site'}});
  assert.equal(foreign.status, 403);
  if (service === 'gateway') {
    assert.equal((await fetch(base + '/api/state', {headers})).status, 401);
  }
  await assert.rejects(createDashboardServer('.', {discoveryToken: ''}), /at least 32 bytes/);
});
