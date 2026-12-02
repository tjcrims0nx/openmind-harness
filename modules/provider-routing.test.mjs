import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {handleChat} from '../lib/omh-chat.mjs';
import {verifyConnector} from '../modules/provider-auth.mjs';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';

const webToken = 'w'.repeat(40);
const openaiKey = 'sk-test-openai-7f3a9c2e';
const anthropicKey = 'sk-test-anthropic-4b8d1e6f';
const geminiKey = 'sk-test-gemini-9a2c5d8b';
const env = {OMH_WEB_ACCESS_TOKEN: webToken, OPENAI_API_KEY: openaiKey, ANTHROPIC_API_KEY: anthropicKey, GEMINI_API_KEY: geminiKey};

function response() {
  return {statusCode: 200, headers: {}, payload: null,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(n) { this.statusCode = n; return this; },
    json(value) { this.payload = value; return this; }};
}
function chatReq(provider, content = 'Hello') {
  return {method: 'POST', headers: {authorization: 'Bearer ' + webToken, 'content-type': 'application/json'},
    body: {provider, messages: [{role: 'user', content}]}};
}
// A local mock provider endpoint that records every request it receives.
async function mockEndpoint(t, handler) {
  const hits = [];
  const server = createServer(async (req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    await once(req, 'end');
    hits.push({method: req.method, url: req.url, headers: {...req.headers}, body});
    handler(req, res, hits);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {url: 'http://127.0.0.1:' + server.address().port, hits};
}
function containsKey(hit, key) {
  return JSON.stringify(hit).includes(key);
}
function json(res, status, data) {
  res.writeHead(status, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(data));
}

test('switching from OpenAI to Anthropic sends each request and credential only to the intended provider', async t => {
  const openai = await mockEndpoint(t, (req, res) => json(res, 200, {choices: [{message: {content: 'Hello back'}}]}));
  const anthropic = await mockEndpoint(t, (req, res) => json(res, 200, {content: [{type: 'text', text: 'Hello back'}]}));
  const endpoints = {openai: openai.url + '/v1/chat/completions', anthropic: anthropic.url + '/v1/messages'};
  const first = response();
  await handleChat(chatReq('openai'), first, {env, endpoints});
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.payload, {provider: 'openai', model: 'gpt-4.1-mini', text: 'Hello back'});
  const second = response();
  await handleChat(chatReq('anthropic'), second, {env, endpoints});
  assert.equal(second.statusCode, 200);
  assert.deepEqual(second.payload, {provider: 'anthropic', model: 'claude-haiku-4-5', text: 'Hello back'});
  assert.equal(openai.hits.length, 1, 'the OpenAI mock must receive exactly the OpenAI request');
  assert.equal(anthropic.hits.length, 1, 'the Anthropic mock must receive exactly the Anthropic request');
  const [openaiHit] = openai.hits;
  assert.equal(openaiHit.method, 'POST');
  assert.equal(openaiHit.url, '/v1/chat/completions');
  assert.equal(openaiHit.headers.authorization, 'Bearer ' + openaiKey);
  assert.ok(!containsKey(openaiHit, anthropicKey), 'the OpenAI request must not carry the Anthropic key');
  const [anthropicHit] = anthropic.hits;
  assert.equal(anthropicHit.method, 'POST');
  assert.equal(anthropicHit.url, '/v1/messages');
  assert.equal(anthropicHit.headers['x-api-key'], anthropicKey);
  assert.equal(anthropicHit.headers['anthropic-version'], '2023-06-01');
  assert.ok(!containsKey(anthropicHit, openaiKey), 'the Anthropic request must not carry the OpenAI key');
  assert.equal(JSON.parse(anthropicHit.body).model, 'claude-haiku-4-5');
});

test('Anthropic and Gemini request shapes use their own headers and response extraction', async t => {
  const anthropic = await mockEndpoint(t, (req, res) => json(res, 200, {content: [{type: 'text', text: 'A1'}, {type: 'text', text: 'A2'}]}));
  const gemini = await mockEndpoint(t, (req, res) => json(res, 200, {candidates: [{content: {parts: [{text: 'G1'}, {text: 'G2'}]}}]}));
  const endpoints = {anthropic: anthropic.url + '/v1/messages', gemini: gemini.url + '/v1beta/models/'};
  const a = response();
  await handleChat(chatReq('anthropic'), a, {env, endpoints});
  assert.equal(a.statusCode, 200);
  assert.equal(a.payload.text, 'A1\nA2', 'Anthropic text blocks are joined');
  assert.equal(anthropic.hits[0].url, '/v1/messages');
  const g = response();
  await handleChat(chatReq('gemini'), g, {env, endpoints});
  assert.equal(g.statusCode, 200);
  assert.equal(g.payload.text, 'G1\nG2', 'Gemini candidate parts are joined');
  assert.equal(gemini.hits[0].url, '/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(gemini.hits[0].headers['x-goog-api-key'], geminiKey);
});

test('missing key on the chat path is a 503 for that provider only', async t => {
  const openai = await mockEndpoint(t, (req, res) => json(res, 200, {choices: [{message: {content: 'Hello back'}}]}));
  const endpoints = {openai: openai.url + '/v1/chat/completions', anthropic: 'http://127.0.0.1:1/v1/messages'};
  const partial = {...env};
  delete partial.ANTHROPIC_API_KEY;
  const denied = response();
  await handleChat(chatReq('anthropic'), denied, {env: partial, endpoints});
  assert.equal(denied.statusCode, 503);
  assert.equal(denied.payload.error, 'Selected provider is not configured on the server');
  const allowed = response();
  await handleChat(chatReq('openai'), allowed, {env: partial, endpoints});
  assert.equal(allowed.statusCode, 200, 'the configured provider still works when another key is missing');
  assert.equal(openai.hits.length, 1);
});

test('a redirect is never followed and the redirect target is never contacted', async t => {
  const openai = await mockEndpoint(t, (req, res) => {
    res.writeHead(302, {Location: 'http://127.0.0.1:1/v1/chat/completions'});
    res.end();
  });
  const other = await mockEndpoint(t, (req, res) => json(res, 200, {choices: [{message: {content: 'leaked'}}]}));
  const endpoints = {openai: openai.url + '/v1/chat/completions'};
  const res = response();
  await handleChat(chatReq('openai'), res, {env, endpoints});
  assert.equal(res.statusCode, 502, 'a redirect must surface as a provider failure, not a followed hop');
  assert.equal(openai.hits.length, 1);
  assert.equal(other.hits.length, 0, 'the redirect target must never be contacted');
});

test('a hanging provider aborts on the injected timeout', async t => {
  // A hanging fetcher that respects the abort signal, the way a real
  // fetch does: it rejects when the signal fires instead of hanging
  // forever. The fallback timer is refed on purpose: AbortSignal.timeout
  // uses an unrefed timer, so without other live work the event loop
  // drains before the signal fires and the test is cancelled. The
  // fallback keeps the loop alive long enough for the signal to fire
  // first; it only fires if the signal never does.
  //
  // Both callbacks reject with the same error on purpose, so the
  // outcome alone cannot tell them apart. Each call records which one
  // settled it, and the test asserts the abort listener fired for both
  // provider paths: if the signal is never threaded through, the
  // fallback settles both and this test fails instead of passing on
  // the 502 alone.
  const settlements = [];
  const hanging = (url, options) => new Promise((resolve, reject) => {
    let settled = false;
    const settle = (via) => {
      if (settled) return;
      settled = true;
      settlements.push(via);
      reject(new Error('The operation timed out'));
    };
    const timer = setTimeout(() => settle('fallback'), 500);
    const onAbort = () => { clearTimeout(timer); settle('abort'); };
    if (options.signal?.aborted) return onAbort();
    options.signal?.addEventListener('abort', onAbort, {once: true});
  });
  const res = response();
  await handleChat(chatReq('openai'), res, {env, fetcher: hanging, timeoutMs: 50});
  assert.equal(res.statusCode, 502);
  assert.equal(res.payload.error, 'Provider unavailable; check server configuration');
  assert.equal(settlements.length, 1, 'handleChat must settle the hanging request exactly once');
  assert.equal(settlements[0], 'abort', 'handleChat must abort the hanging request via the signal, not the fallback timer');
  const unreachable = await verifyConnector('openai', {env, fetchImpl: hanging, timeoutMs: 50});
  assert.equal(unreachable.status, 'unreachable');
  assert.equal(unreachable.verified, false);
  assert.equal(settlements.length, 2, 'verifyConnector must settle the hanging request exactly once');
  assert.equal(settlements[1], 'abort', 'verifyConnector must abort the hanging request via the signal, not the fallback timer');
});

test('an upstream failure that echoes the key never leaks it in the response or the log', async t => {
  const leaking = await mockEndpoint(t, (req, res) => json(res, 401, {error: 'bad key ' + openaiKey}));
  const endpoints = {openai: leaking.url + '/v1/chat/completions'};
  const res = response();
  await handleChat(chatReq('openai'), res, {env, endpoints});
  assert.equal(res.statusCode, 502);
  assert.ok(!JSON.stringify(res.payload).includes(openaiKey), 'the 502 response must not contain the key');
  const logged = [];
  const original = console.error;
  console.error = (...args) => { logged.push(args.map(String).join(' ')); };
  try {
    const throwing = () => { throw new Error('boom ' + anthropicKey); };
    const second = response();
    await handleChat(chatReq('anthropic'), second, {env, fetcher: throwing});
    assert.equal(second.statusCode, 502);
  } finally {
    console.error = original;
  }
  assert.ok(!logged.join('\n').includes(anthropicKey), 'a thrown error carrying the key must not be logged');
});

test('a dashboard restart keeps the same provider availability and routing', async t => {
  const state = await mkdtemp(join(tmpdir(), 'omh-provider-restart-'));
  t.after(() => rm(state, {recursive: true, force: true}));
  const openai = await mockEndpoint(t, (req, res) => json(res, 200, {choices: [{message: {content: 'Hello back'}}]}));
  const anthropic = await mockEndpoint(t, (req, res) => json(res, 200, {content: [{type: 'text', text: 'Hello back'}]}));
  const endpoints = {openai: openai.url + '/v1/chat/completions', anthropic: anthropic.url + '/v1/messages'};
  async function probe() {
    const server = await createDashboardServer(state, {chatEnv: env, chatEndpoints: endpoints});
    t.after(() => new Promise(resolve => server.close(resolve)));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const session = await (await fetch(base + '/api/session')).json();
    const listing = await (await fetch(base + '/api/chat')).json();
    const answers = [];
    for (const provider of ['openai', 'anthropic']) {
      const post = JSON.stringify({provider, messages: [{role: 'user', content: 'Hello'}]});
      const reply = await fetch(base + '/api/chat', {method: 'POST', headers: {'Content-Type': 'application/json', Origin: base, 'X-OMH-CSRF': session.csrf}, body: post});
      answers.push({provider, status: reply.status, body: await reply.json()});
    }
    await new Promise(resolve => server.close(resolve));
    return {listing, answers};
  }
  const before = await probe();
  const after = await probe();
  assert.deepEqual(after.listing, before.listing, 'the provider list must be identical after restart');
  assert.deepEqual(after.answers, before.answers, 'routing must be identical after restart');
  assert.equal(openai.hits.length, 2, 'each restart must route exactly one OpenAI request');
  assert.equal(anthropic.hits.length, 2, 'each restart must route exactly one Anthropic request');
});
