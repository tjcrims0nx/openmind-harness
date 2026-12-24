import test from 'node:test';
import assert from 'node:assert/strict';
import {approvedOrigin,parseCustomOrigins,customEndpoint,sendCustomChat} from '../lib/custom-provider.mjs';
const origin='https://api.fixture.net',origins=[origin];
const config={endpoint:origin+'/v1/chat/completions',model:'fixture/text',key:'inert-test-key'};
const messages=[{role:'user',content:'Hello'}];
const signal=new AbortController().signal;
test('only exact administrator-approved HTTPS origins and canonical API paths',()=>{
 assert.deepEqual(parseCustomOrigins(undefined),[]);
 assert.deepEqual(parseCustomOrigins(origin),origins);
 for(const x of ['http://api.fixture.net','https://localhost','https://192.168.0.1','https://127.1','https://[::1]','https://router.local','https://router.internal','https://api.fixture.net:444','https://user@api.fixture.net','https://api.fixture.net/a','https://*.fixture.net','https://api.fixture.net;connect-src','https://api.fixture.net?x=y'])assert.throws(()=>approvedOrigin(x),undefined,x);
 for(const x of ['', 'https://other.fixture.net/v1','https://api.fixture.net.evil.net/v1','https://api.fixture.net/../v1','https://api.fixture.net/v1?x=y','https://api.fixture.net/v1#x','https://api.fixture.net/v1%2Fchat','https://api.fixture.net/v1//chat','https://api.fixture.net\\v1'])assert.throws(()=>customEndpoint(x,origins),undefined,x);
 assert.equal(customEndpoint(origin,origins),config.endpoint);
 assert.equal(customEndpoint(origin+'/v1/',origins),config.endpoint);
 assert.equal(customEndpoint(config.endpoint,origins),config.endpoint);
 assert.equal(customEndpoint(origin+'/openai/v1',origins),origin+'/openai/v1/chat/completions');
});
test('no outbound call for unapproved endpoint, invalid key/model or attachments',async()=>{
 let calls=0;const fetcher=async()=>{calls++;throw Error('unexpected request')};
 for(const c of [{...config,endpoint:'https://unapproved.fixture.net/v1/chat/completions'},{...config,key:'short'},{...config,model:'invalid model'}]){
  await assert.rejects(sendCustomChat(c,messages,origins,signal,fetcher));
 }
 await assert.rejects(sendCustomChat(config,[{...messages[0],attachments:[{}]}],origins,signal,fetcher));
 assert.equal(calls,0);
});
test('browser-only bearer auth, no cookies, no redirect, no referrer, one bounded text request',async()=>{
 let calls=0;const answer=await sendCustomChat(config,messages,origins,signal,async(url,init)=>{
  calls++;assert.equal(url,config.endpoint);assert.equal(init.headers.Authorization,'Bearer '+config.key);
  assert.equal(init.mode,'cors');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');assert.equal(init.referrerPolicy,'no-referrer');assert.equal(init.cache,'no-store');
  assert.deepEqual(JSON.parse(init.body),{model:'fixture/text',messages,stream:false,max_tokens:1024});
  return Response.json({choices:[{message:{content:'Fixture answer'}}]});
 });
 assert.equal(calls,1);assert.deepEqual(answer,{text:'Fixture answer',model:'fixture/text'});
});
test('provider errors and invalid replies reveal neither keys nor response payload',async()=>{
 for(const response of [
  ()=>new Response(config.key,{status:401}),
  ()=>Response.json({error:config.key}),
  ()=>new Response(config.key,{headers:{'Content-Type':'text/html'}}),
  ()=>Response.json({choices:[{message:{content:'x'.repeat(300000)}}]}),
 ]){
  await assert.rejects(sendCustomChat(config,messages,origins,signal,async()=>response()),error=>!error.message.includes(config.key));
 }
 await assert.rejects(sendCustomChat(config,messages,origins,signal,async()=>{throw Error(config.key)}),error=>/CORS/.test(error.message)&&!error.message.includes(config.key));
});

test('plain AbortController supports older browsers; Stop forwards cancellation without a new request',async()=>{
 const controller=new AbortController();let count=0;
 const promise=sendCustomChat(config,messages,origins,controller.signal,async(url,init)=>{
  count++;
  return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Error('Aborted')),{once:true}));
 });
 controller.abort();
 await assert.rejects(promise,/Reply stopped/);
 await assert.rejects(sendCustomChat(config,messages,origins,controller.signal,async()=>{count++;throw Error('Unexpected request');}),/Reply stopped/);
 assert.equal(count,1);
});

test('Anthropic picker accepts only exact official HTTPS Messages URL and documented model IDs', async()=>{
 const {anthropicEndpoint,ANTHROPIC_ENDPOINT,validAnthropicModel}=await import('../lib/custom-provider.mjs');
 for(const url of ['https://api.anthropic.com','https://api.anthropic.com/v1','https://api.anthropic.com/v1/messages'])assert.equal(anthropicEndpoint(url),ANTHROPIC_ENDPOINT);
 for(const url of ['https://api.fixture.net/v1/messages','http://api.anthropic.com/v1/messages','https://api.anthropic.com:443/v1/messages','https://user@api.anthropic.com/v1/messages','https://api.anthropic.com/v1/messages?x=y','https://api.anthropic.com/v1/models','https://api.anthropic.com/other','https://127.0.0.1/v1/messages'])assert.throws(()=>anthropicEndpoint(url),undefined,url);
 for(const model of ['claude-haiku-4-5','claude-sonnet-4-6','claude-opus-4-6'])assert.equal(validAnthropicModel(model),true);
 for(const model of ['claude-other','fixture/text','',null,{},'claude-haiku-4-5:extra'])assert.equal(validAnthropicModel(model),false);
});
