import {timingSafeEqual} from 'node:crypto';

export function createDiscovery(service, token = process.env.OMH_DISCOVERY_TOKEN) {
  if (token !== undefined && (typeof token !== 'string' || Buffer.byteLength(token) < 32)) {
    throw new Error('OMH discovery token must contain at least 32 bytes');
  }
  const expected = token && Buffer.from('Bearer ' + token);
  return function discover(request, send) {
    const supplied = Buffer.from(request.headers.authorization || '');
    if (!expected || expected.length !== supplied.length || !timingSafeEqual(supplied, expected)) {
      return send(401, {error: {code: 'unauthorized'}});
    }
    if (request.method !== 'GET') return send(405, {error: {code: 'method_not_allowed'}});
    if (request.url === '/api/v1/ready') return send(200, {version: 1, service, ready: true});
    if (request.url === '/api/v1/capabilities') {
      return send(200, {version: 1, operations: ['ready', 'capabilities']});
    }
    return send(404, {error: {code: 'unknown_operation'}});
  };
}
