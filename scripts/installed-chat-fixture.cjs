'use strict';
// Test-only upstream on the same fixed loopback origin used by the Ollama route.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

const model = 'omh-installed-chat-fixture';
const answerPrompt = 'Start with ORBIT, then output 120 numbered short sentences about astronomy, one per line.';
const cancelPrompt = 'Write 200 numbered paragraphs about astronomy.';

async function startFixture(marker, port = 11434, {holdFirstDelta=false} = {}) {
  let allowFirstDelta;
  const firstDeltaReady = holdFirstDelta ? new Promise(resolve=>{allowFirstDelta=resolve;}) : Promise.resolve();
  let response, complete = false, cancelled = false, requests = 0, failed = false;
  const delta = text => 'data: ' + JSON.stringify({choices:[{delta:{content:text}}]}) + '\n\n';
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, undefined);
      assert.ok(!JSON.stringify(req.headers).includes(marker));
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        assert.ok(raw.length <= 22000);
      }
      assert.ok(!raw.includes(marker));
      const body = JSON.parse(raw);
      assert.equal(body.model, model);
      assert.equal(body.stream, true);
      const last = body.messages.at(-1);
      assert.equal(last.role, 'user');
      const index = ++requests;
      assert.equal(last.content, index === 1 ? answerPrompt : cancelPrompt);
      assert.ok(index <= 2);
      if (index === 2) {
        assert.ok(complete);
        res.once('close', () => { cancelled = !res.writableEnded; });
      }
      res.writeHead(200, {'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      if (index === 1) {
        response = res;
        if (holdFirstDelta) {
          await Promise.race([firstDeltaReady, once(res, 'close')]);
          if (res.destroyed) return;
        }
      }
      res.write(delta(index === 1 ? 'ORBIT' : 'Cancellation fixture is streaming.'));
      // The test drives the first stream to completion only after observing a
      // rendered delta. The second must stay open until the real client aborts.
    } catch {
      failed = true;
      res.destroy();
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: server.address().port,
    releaseFirstDelta() { allowFirstDelta?.(); },
    finish() {
      assert.ok(response && !complete && !failed);
      complete = true;
      response.end(delta(' continues into a complete reply.') + 'data: [DONE]\n\n');
    },
    async verifyCancellation() {
      for (let i = 0; i < 150 && !cancelled && !failed; i++) await delay(100);
      assert.ok(!failed && complete && cancelled && requests === 2, 'Expected two valid upstream requests and an observed cancellation');
    },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
module.exports = { startFixture, model, answerPrompt, cancelPrompt };
