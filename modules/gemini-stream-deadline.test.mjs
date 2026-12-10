import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {handleChat} from '../lib/omh-chat.mjs';

async function listen(t,handler){
 const server=createServer(handler);
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>new Promise(resolve=>{
  server.close(resolve);
  server.closeAllConnections();
 }));
 return 'http://127.0.0.1:'+server.address().port;
}
const providerFrame=(text,finishReason)=>'data: '+JSON.stringify({
 candidates:[{...(text?{content:{parts:[{text}]}}:{}),...(finishReason?{finishReason}:{})}]
})+'\n\n';

async function fixture(t,delay,{timeoutMs,first=true,finish=true,signal,onUpstreamClose,onRequest}={}){
 const upstream=await listen(t,(req,res)=>{
  req.resume();
  if(onUpstreamClose)res.once('close',onUpstreamClose);
  if(onRequest)return onRequest(req,res);
  const begin=()=>res.writeHead(200,{'Content-Type':'text/event-stream'});
  if(first){begin();res.write(providerFrame('ORBIT '));}
  else if(!finish)return;
  const timer=setTimeout(()=>{
   if(!first)begin();
   res.end(providerFrame('complete','STOP'));
  },delay);
  res.on('close',()=>clearTimeout(timer));
 });
 const downstream=await listen(t,async(req,res)=>{
  req.resume();
  const adapter={
   setHeader(name,value){res.setHeader(name,value);return this;},
   status(status){res.statusCode=status;return this;},
   json(value){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));}
  };
  await handleChat({method:req.method,headers:req.headers,body:{provider:'gemini',messages:[{role:'user',content:'Astronomy question'}]}},adapter,{
   env:{GEMINI_API_KEY:'fixture-only'},endpoints:{gemini:upstream+'/'},streamResponse:res,timeoutMs,
   accessCheck:()=>({ok:true,status:200})
  });
 });
 return fetch(downstream,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},signal});
}

test('Gemini survives the old 25s deadline before headers and during streaming', {timeout:40000,concurrency:true},async t=>{
 await Promise.all([true,false].map(first=>t.test(first?'slow final delta':'slow initial response',async t=>{
  const response=await fixture(t,26000,{first});
  assert.equal(response.status,200);
  const frames=(await response.text()).trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(frames.slice(0,-1).map(frame=>frame.delta),first?['ORBIT ','complete']:['complete']);
  assert.equal(frames.at(-1).done,true);
 })));
});

test('Gemini upstream deadline is still enforced before and after a delta', {timeout:8000,concurrency:true},async t=>{
 await Promise.all([true,false].map(first=>t.test(first?'partial stream ends with timeout, not done':'no upstream headers yields 504',async t=>{
  const response=await fixture(t,5000,{timeoutMs:1000,first,finish:false});
  if(!first){
   assert.equal(response.status,504);
   assert.deepEqual(await response.json(),{error:'Provider response timed out.'});
  }else{
   assert.equal(response.status,200);
   assert.deepEqual((await response.text()).trimEnd().split('\n').map(JSON.parse),[
    {delta:'ORBIT '},{error:'Provider response timed out',code:'provider-timeout'}
   ]);
  }
 })));
});

test('client cancellation closes the upstream Gemini stream', {timeout:5000},async t=>{
 const abort=new AbortController();
 const {promise:closed,resolve}=Promise.withResolvers();
 const response=await fixture(t,75000,{signal:abort.signal,onUpstreamClose:resolve});
 assert.equal(response.status,200);
 assert.ok((await response.body.getReader().read()).value?.length);
 abort.abort();
 assert.equal(await Promise.race([closed.then(()=>true),sleep(1500,false,{ref:false})]),true);
});

test('real HTTP transport retries temporary 503 before streaming without duplicating a reply', {timeout:8000},async t=>{
 let calls=0;
 const response=await fixture(t,0,{timeoutMs:5000,onRequest(req,res){
  calls++;
  if(calls<=2){res.writeHead(503,{'Retry-After':'0'});res.end('temporary unavailable');return;}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  res.write(providerFrame('ORBIT '));
  res.end(providerFrame('complete','STOP'));
 }});
 assert.equal(response.status,200);
 const frames=(await response.text()).trimEnd().split('\n').map(JSON.parse);
 assert.deepEqual(frames.slice(0,-1),[{delta:'ORBIT '},{delta:'complete'}]);
 assert.equal(frames.at(-1).done,true);
 assert.equal(calls,3);
});
test('503 retry exhaustion and excessive Retry-After remain explicit failures',{timeout:8000},async t=>{
 for(const [retryAfter,expected] of [['0',3],['60',1]]){
  await t.test('Retry-After '+retryAfter,async t=>{
   let calls=0;
   const response=await fixture(t,0,{timeoutMs:5000,onRequest(req,res){
    calls++;res.writeHead(503,{'Retry-After':retryAfter});res.end('temporary unavailable');
   }});
   assert.equal(response.status,502);
   assert.deepEqual(await response.json(),{error:'Provider request failed (HTTP 503)'});
   assert.equal(calls,expected);
  });
 }
});
test('midstream 503 is not replayed or reported as success',{timeout:8000},async t=>{
 let calls=0;
 const response=await fixture(t,0,{timeoutMs:5000,onRequest(req,res){
  calls++;res.writeHead(200,{'Content-Type':'text/event-stream'});
  res.write(providerFrame('partial'));
  res.end('data: '+JSON.stringify({error:{code:503,message:'private provider detail'}})+'\n\n');
 }});
 assert.equal(response.status,200);
 assert.deepEqual((await response.text()).trimEnd().split('\n').map(JSON.parse),[
  {delta:'partial'},{error:'Provider stream interrupted',code:'upstream-error'}
 ]);
 assert.equal(calls,1);
});
