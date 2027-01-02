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
  const {binding,createMarkerStore,createGate}=require('./receipt-control.cjs');
  const crypto=require('node:crypto');
  const store=createMarkerStore(root);
  const fixture=receiver(store.has,store.markProvider);
  const publish=(name,value)=>fs.writeFileSync(join(root,name),value,{flag:'wx',mode:0o600});
  assert(store.integrity());
  assert(!['endpoint','finish','control-endpoint','control-nonce','final-evidence'].some(name=>fs.existsSync(join(root,name))));
  const server=https.createServer({
    key:fs.readFileSync(join(root,'key.pem')),cert:fs.readFileSync(join(root,'cert.pem'))
  },fixture.receive);
  server.on('clientError',(_,socket)=>{fixture.reject();socket.destroy();});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const endpoint='https://127.0.0.1:'+server.address().port+'/v1';
  let gate=null,controlBusy=false,controlCount=0,tcpCount=0,tlsCount=0;
  function rejectControl(){if(gate)gate.poison();else{store.poison();fixture.reject();}}
  const control=https.createServer({
    key:fs.readFileSync(join(root,'control-leaf.key')),cert:fs.readFileSync(join(root,'control-leaf.pem')),
    minVersion:'TLSv1.3',maxVersion:'TLSv1.3',requestCert:false,
    requestTimeout:6000,headersTimeout:5000,keepAliveTimeout:1000,
  },async(req,res)=>{
    try{
      assert(gate&&!gate.isInvalid()&&!controlBusy&&++controlCount<=6);
      controlBusy=true;
      assert(req.method==='POST'&&['/enroll','/receipt'].includes(req.url)&&req.httpVersion==='1.1');
      assert(req.rawHeaders.length%2===0&&req.rawHeaders.length<=24);
      const rawNames=req.rawHeaders.filter((_,i)=>i%2===0).map(name=>name.toLowerCase());
      assert.equal(new Set(rawNames).size,rawNames.length); // normalized headers can hide duplicates
      assert.equal(req.headers.host,'127.0.0.1:'+control.address().port);
      assert.equal(req.headers['content-type'],'application/octet-stream');
      assert(/^[1-9][0-9]{0,3}$/.test(req.headers['content-length']||''));
      const size=Number(req.headers['content-length']);assert(size<=1024);
      for(const name of ['authorization','proxy-authorization','cookie','transfer-encoding']){
        assert(!rawNames.includes(name)&&!Object.hasOwn(req.headers,name));
      }
      assert(req.socket.remoteAddress==='127.0.0.1'&&req.socket.localAddress==='127.0.0.1'&&req.socket.getProtocol()==='TLSv1.3');
      const chunks=[];let total=0;
      for await(const chunk of req){total+=chunk.length;assert(total<=size);chunks.push(chunk);}
      assert.equal(total,size);assert(!gate.isInvalid());
      const raw=Buffer.concat(chunks);
      const response=req.url==='/enroll'?gate.enroll(raw):gate.receipt(raw);
      assert(!gate.isInvalid()&&response.length<=1024);
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':response.length,
        'Cache-Control':'no-store','Connection':'close'});
      res.once('finish',()=>{controlBusy=false;});
      res.end(response);
    }catch{rejectControl();res.destroy();}
  });
  control.on('connection',socket=>{
    if(++tcpCount>6||socket.remoteAddress!=='127.0.0.1'||socket.localAddress!=='127.0.0.1'){
      rejectControl();socket.destroy();
    }
  });
  control.on('secureConnection',socket=>{
    if(++tlsCount>6||socket.getProtocol()!=='TLSv1.3'){rejectControl();socket.destroy();}
  });
  control.on('tlsClientError',()=>rejectControl());
  control.on('clientError',(_,socket)=>{rejectControl();socket.destroy();});
  control.listen(0,'127.0.0.1');await once(control,'listening');
  const controlEndpoint='https://127.0.0.1:'+control.address().port;
  const nonce=crypto.randomBytes(32).toString('hex');
  // Servers already hold these synthetic private keys; the AUT never sees key files.
  for(const name of ['key.pem','control-leaf.key','control-ca.key'])fs.unlinkSync(join(root,name));
  assert(!['key.pem','control-leaf.key','control-ca.key'].some(name=>fs.existsSync(join(root,name))));
  publish('control-endpoint',controlEndpoint);
  publish('control-nonce',nonce);
  gate=createGate({root,bind:binding(root,endpoint,controlEndpoint,nonce),nonce,store,reject:()=>fixture.reject()});
  assert(!gate.isInvalid());
  publish('endpoint',endpoint); // original readiness barrier; both servers and key cleanup complete
  const deadline=setTimeout(()=>process.exit(1),360000);
  while(!fs.existsSync(join(root,'finish'))&&!gate.isInvalid())await new Promise(resolve=>setTimeout(resolve,100));
  await Promise.all([server,control].map(s=>new Promise((resolve,reject)=>{s.close(err=>err?reject(err):resolve());s.closeAllConnections();})));
  assert(!gate.isInvalid()&&!controlBusy&&controlCount===6&&tcpCount===6&&tlsCount===6);
  const finalPath=join(root,'final-evidence');
  const fd=fs.openSync(finalPath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  let final;
  try {
    const st=fs.fstatSync(fd);
    assert(st.isFile()&&st.nlink===1&&st.size>0&&st.size<=1024&&(st.mode&0o777)===0o600);
    final=fs.readFileSync(fd);assert.equal(final.length,st.size);
  } finally {fs.closeSync(fd);}
  gate.verifyFinal(final);fixture.verify();assert(store.integrity());
  clearTimeout(deadline);
  console.log('Loopback receiver verified one catalog and one exact chosen-model request.');
  console.log('Native XCTest signed receipt transcript verified (post-click markers only).');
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
if(require.main===module)(process.argv[2]==='--self-test'?selfTest():main(process.argv[2])).catch(()=>{
  console.error('Loopback receiver failed.'); process.exit(1);
});
module.exports={receiver};
