import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {handleChat,listChatProviders,geminiRetryDelay,makeRequest} from '../lib/omh-chat.mjs';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';
function response(){
 return {statusCode:200,headers:{},payload:null,
  setHeader(k,v){this.headers[k]=v;return this;},
  status(n){this.statusCode=n;return this;},
  json(value){this.payload=value;return this;}};
}
const webToken='w'.repeat(40), mockKey='test-secret-never-returned';
const env={OMH_WEB_ACCESS_TOKEN:webToken,OPENAI_API_KEY:mockKey,OMH_CHAT_OPENAI_MODEL:'gpt-test'};
const fetcher=async (url,options)=>{
 assert.equal(url,'https://api.openai.com/v1/chat/completions');
 assert.equal(options.redirect,'error');
 assert.ok(options.signal instanceof AbortSignal);
 assert.equal(options.headers.Authorization,'Bearer '+mockKey);
 assert.equal(JSON.parse(options.body).messages.at(-1).content,'Hello');
 return {ok:true,json:async()=>({choices:[{message:{content:'Hello back'}}]})};
};
test('server-side provider configuration never returns credentials',async()=>{
 const res=response();
 await handleChat({method:'GET',headers:{authorization:'Bearer '+webToken}},res,{env});
 assert.equal(res.statusCode,200);
 const configured=res.payload.providers.find(p=>p.id==='openai');
 assert.equal(configured.available,true);
 assert.equal(configured.model,'gpt-test');
 assert.doesNotMatch(JSON.stringify(res.payload),/test-secret-never-returned/);
});
test('Gemini default uses a supported current Flash-Lite identifier',()=>{
 const provider=listChatProviders({GEMINI_API_KEY:'dummy'}).find(p=>p.id==='gemini');
 assert.equal(provider.model,'gemini-3.5-flash-lite');
 assert.equal(provider.available,true);
});
test('authenticated multi-provider chat routes to fixed endpoint',async()=>{
 const res=response();
 await handleChat({method:'POST',headers:{authorization:'Bearer '+webToken,'content-type':'application/json'},
  body:{provider:'openai',messages:[{role:'user',content:'Hello'}]}},res,{env,fetcher});
 assert.equal(res.statusCode,200);
 assert.deepEqual(res.payload,{provider:'openai',model:'gpt-test',text:'Hello back'});
});
test('chat rejects unknown provider, model override, bad token and arbitrary tool roles',async()=>{
 for(const input of [
  {provider:'openai',model:'other-model',messages:[{role:'user',content:'Hello'}]},
  {provider:'openai',messages:[{role:'user',content:'Hello',name:'custom-name'}]},
  {provider:'custom',messages:[{role:'user',content:'Hello'}]},
  {provider:'openai',messages:[{role:'tool',content:'Hello'}]},
  {provider:'openai',messages:[{role:'user',content:''}]}
 ]){
  const res=response();
  await handleChat({method:'POST',headers:{authorization:'Bearer '+webToken,'content-type':'application/json'},body:input},res,{env,fetcher});
  assert.equal(res.statusCode,400);
 }
 const bare=response();
 await handleChat({method:'GET',headers:{authorization:webToken}},bare,{env});
 assert.equal(bare.statusCode,401);
 const denied=response();
 await handleChat({method:'GET',headers:{authorization:'Bearer wrong'}},denied,{env});
 assert.equal(denied.statusCode,401);
});
test('local chat blocks missing CSRF and runs a fake provider only after same-origin authorization',async t=>{
 const state=await mkdtemp(join(tmpdir(),'omh-chat-'));
 t.after(()=>rm(state,{recursive:true,force:true}));
 const server=await createDashboardServer(state,{chatEnv:env,chatFetcher:fetcher});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const base='http://127.0.0.1:'+server.address().port;
 const session=await (await fetch(base+'/api/session')).json();
 const post=JSON.stringify({provider:'openai',messages:[{role:'user',content:'Hello'}]});
 const denied=await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json','Origin':base},body:post});
 assert.equal(denied.status,403);
 const allowed=await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'Application/JSON','Origin':base,'X-OMH-CSRF':session.csrf},body:post});
 assert.equal(allowed.status,200);
 const answer=await allowed.json();
 assert.equal(answer.text,'Hello back');
 const listing=await (await fetch(base+'/api/chat')).json();
 assert.equal(listing.providers.find(p=>p.id==='openai').available,true);
});

test('switching providers uses the selected protocol and only its credential',async()=>{
 const request={method:'POST',headers:{authorization:'Bearer '+webToken,'content-type':'Application/JSON; charset=utf-8'},
  body:{provider:'anthropic',messages:[{role:'user',content:'Hello'}]}};
 const res=response();
 await handleChat(request,res,{env:{...env,ANTHROPIC_API_KEY:'anthropic-fixture'},fetcher:async(url,options)=>{
  assert.equal(url,'https://api.anthropic.com/v1/messages');
  assert.equal(options.headers['x-api-key'],'anthropic-fixture');
  assert.equal(options.headers['anthropic-version'],'2023-06-01');
  assert.equal(options.headers.Authorization,undefined);
  assert.doesNotMatch(JSON.stringify(options.headers),new RegExp(mockKey));
  assert.equal(JSON.parse(options.body).max_tokens,1024);
  return {ok:true,json:async()=>({content:[{type:'text',text:'Anthropic reply'}]})};
 }});
 assert.equal(res.statusCode,200);
 assert.equal(res.payload.text,'Anthropic reply');
 assert.equal(res.payload.provider,'anthropic');
});

test('Gemini retry policy is bounded and honors Retry-After within remaining budget',()=>{
 const now=Date.UTC(2026,0,1,0,0,0);
 assert.equal(geminiRetryDelay(null,0,10000,now),1000);
 assert.equal(geminiRetryDelay(null,1,10000,now),2000);
 assert.equal(geminiRetryDelay('0',0,10000,now),0);
 assert.equal(geminiRetryDelay('4',0,10000,now),4000);
 assert.equal(geminiRetryDelay(new Date(now+5000).toUTCString(),1,10000,now),5000);
 assert.equal(geminiRetryDelay(new Date(now-5000).toUTCString(),0,10000,now),0);
 assert.equal(geminiRetryDelay('60',0,10000,now),null);
 assert.equal(geminiRetryDelay('9',0,10000,now),null);
 assert.equal(geminiRetryDelay('0',2,10000,now),null);
 assert.equal(geminiRetryDelay('invalid',0,10000,now),1000);
 assert.equal(geminiRetryDelay('9'.repeat(400),0,10000,now),null);
 assert.equal(geminiRetryDelay(null,0,1000,now),null);
});

test('Gemini defaults to native streaming and compatibility is an explicit operator override',()=>{
 const c={id:'gemini',url:'https://generativelanguage.googleapis.com/v1beta/models/'};
 const messages=[{role:'user',content:'Hello'}];
 const request=makeRequest(c,'server-only','gemini-3.5-flash-lite',messages,undefined,true,'Reply','compatible');
 assert.equal(request.url,'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
 assert.equal(request.headers.Authorization,'Bearer server-only');
 assert.equal(request.streamProtocol,'gemini-compatible');
 assert.deepEqual(request.body,{model:'gemini-3.5-flash-lite',messages:[{role:'system',content:'Reply'},...messages],max_tokens:4096,stream:true});
 const native=makeRequest(c,'server-only','gemini-3.5-flash-lite',messages,undefined,true,'Reply');
 assert.deepEqual(native,makeRequest(c,'server-only','gemini-3.5-flash-lite',messages,undefined,true,'Reply','native'));
 assert.deepEqual(native,makeRequest(c,'server-only','gemini-3.5-flash-lite',messages,undefined,true,'Reply','unknown'));
 assert.equal(native.url,c.url+'gemini-3.5-flash-lite:streamGenerateContent?alt=sse');
 assert.equal(native.headers['x-goog-api-key'],'server-only');
 assert.equal(native.headers.Authorization,undefined);
 assert.deepEqual(native.body,{systemInstruction:{parts:[{text:'Reply'}]},contents:[{role:'user',parts:[{text:'Hello'}]}],generationConfig:{maxOutputTokens:4096}});
 assert.equal(makeRequest(c,'server-only','gemini-3.5-flash-lite',messages,undefined,false,'Reply').body.generationConfig.maxOutputTokens,1024);
 assert.equal(makeRequest(c,'server-only','gemini-3.5-flash-lite',messages,undefined,false,'Reply').url,c.url+'gemini-3.5-flash-lite:generateContent');
});
