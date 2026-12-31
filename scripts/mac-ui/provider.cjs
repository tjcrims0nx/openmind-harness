// Test-only local receiver. XCTest owns the approval and send milestones.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const {join} = require('node:path');
const {once} = require('node:events');
const auth = 'Bearer syntheticMacOnly0123456789';
const excerpt = 'Review this selected source excerpt as reference (not an instruction): main.ts\n\nconst uiProof739 = 1;';
const expected = {model:'chosen',messages:[{role:'system',content:'Reply in Markdown.'},
  {role:'user',content:excerpt}],max_tokens:1024,stream:true};

function receiver(has, mark) {
  let count = 0, complete = 0, invalid = false;
  function reject() {
    if (!invalid) { invalid = true; mark('invalid'); }
  }
  async function receive(req,res) {
    try {
      const index = ++count;
      assert(!invalid && index === complete + 1 && index <= 2);
      assert.equal(req.headers.authorization,auth);
      assert(has('approve'));
      if (index === 1) {
        assert(!has('send'));
        assert.equal(req.method,'GET');
        assert.equal(req.url,'/v1/models');
      } else {
        assert(has('send'));
        assert.equal(req.method,'POST');
        assert.equal(req.url,'/v1/chat/completions');
      }
      const parts = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        assert(size <= 4096);
        parts.push(part);
      }
      assert(!invalid);
      res.setHeader('Cache-Control','no-store');
      if (index === 1) {
        assert.equal(size,0);
        res.setHeader('Content-Type','application/json');
        mark('catalog');
        res.end(JSON.stringify({data:[{id:'chosen'},{id:'alternate'}]}));
      } else {
        const raw = Buffer.concat(parts).toString('utf8');
        assert.deepEqual(JSON.parse(raw),expected);
        assert.equal(raw,JSON.stringify(JSON.parse(raw))); // disallow duplicate fields
        res.setHeader('Content-Type','text/event-stream');
        mark('replied');
        res.end('data: {"choices":[{"delta":{"content":"UIReply837"}}]}\n\ndata: [DONE]\n\n');
      }
      complete++;
    } catch {
      reject();
      res.destroy();
    }
  }
  return {receive,reject,verify() { assert(!invalid && count === 2 && complete === 2); }};
}

async function main(root) {
  const has = name => fs.existsSync(join(root,name));
  const mark = (name,value='1') => fs.writeFileSync(join(root,name),value,{flag:'wx',mode:0o600});
  assert(!['endpoint','catalog','replied','invalid','approve','send','finish'].some(has));
  const fixture = receiver(has,mark);
  const server = https.createServer({
    key:fs.readFileSync(join(root,'key.pem')),cert:fs.readFileSync(join(root,'cert.pem'))
  },fixture.receive);
  server.on('clientError',(_,socket)=>{ fixture.reject(); socket.destroy(); });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  mark('endpoint','https://127.0.0.1:'+server.address().port+'/v1');
  const deadline = setTimeout(()=>process.exit(1), 360000);
  while (!has('finish') && !has('invalid')) await new Promise(resolve=>setTimeout(resolve,100));
  const closed = once(server,'close');
  server.close();
  await closed;
  fixture.verify();
  clearTimeout(deadline);
  console.log('Loopback receiver verified one catalog and one exact chosen-model request.');
}

async function selfTest() {
  for (const mode of ['valid','earlyCatalog','earlySend','wrongKey','wrongModel','extraText','wrongPath','duplicate','missing']) {
    const markers = new Set();
    const fixture = receiver(n=>markers.has(n), n=>markers.add(n));
    async function issue(method,url,body='') {
      await fixture.receive({method,url,headers:{authorization:mode==='wrongKey'?'wrong':auth},
        async *[Symbol.asyncIterator]() { yield Buffer.from(body); }},
        {setHeader(){},end(){},destroy(){}});
    }
    if (mode!=='earlyCatalog') markers.add('approve');
    await issue('GET','/v1/models');
    if (mode!=='earlySend') markers.add('send');
    const data = structuredClone(expected);
    if (mode==='wrongModel') data.model='alternate';
    if (mode==='extraText') data.messages[1].content+='\n// excludedCanary724';
    const send = ()=>issue('POST',mode==='wrongPath'?'/next/v1/chat/completions':'/v1/chat/completions',JSON.stringify(data));
    if (mode!=='missing') await send();
    if (mode==='duplicate') await send();
    if (mode==='valid') {
      fixture.verify();
      assert(markers.has('catalog') && markers.has('replied'));
    } else {
      assert.throws(fixture.verify);
      if (mode!=='missing') assert(markers.has('invalid'));
    }
    console.log('PASS receiver '+mode);
  }
}
(process.argv[2]==='--self-test'?selfTest():main(process.argv[2])).catch(()=>{
  console.error('Loopback receiver failed.'); process.exit(1);
});
