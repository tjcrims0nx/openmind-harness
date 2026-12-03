import {timingSafeEqual} from 'node:crypto';

export function createDiscovery(service, token = process.env.OMH_DISCOVERY_TOKEN) {
  if (token !== undefined && (typeof token !== 'string' || Buffer.byteLength(token) < 32)) {
    throw new Error('OMH discovery token must contain at least 32 bytes');
  }
  const expected = token && Buffer.from(token);
  return function discover(request, send) {
    const match = /^Bearer +(.+)$/i.exec(request.headers.authorization || '');
    const supplied = Buffer.from(match?.[1] || '');
    if (!expected || expected.length !== supplied.length || !timingSafeEqual(supplied, expected)) {
      return send(401, {error: {code: 'unauthorized'}}, {'WWW-Authenticate': 'Bearer realm="omh-discovery"'});
    }
    if (request.method !== 'GET') return send(405, {error: {code: 'method_not_allowed'}}, {Allow: 'GET'});
    if (request.url === '/api/v1/ready') return send(200, {version: 1, service, ready: true});
    if (request.url === '/api/v1/capabilities') {
      return send(200, {version: 1, operations: ['ready', 'capabilities']});
    }
    return send(404, {error: {code: 'unknown_operation'}});
  };
}
