import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {configs} from '../lib/provider-config.mjs';
import {createPersonalSession,personalProviderInfo} from '../lib/personal-provider-session.mjs';
import {handleChat} from '../lib/omh-chat.mjs';
const key='fixture-personal-only';
const sse=x=>new Response(x,{headers:{'content-type':'text/event-stream'}});
const standard='data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n';
const messages=[{role:'user',content:'fixture question'}];
const rows=personalProviderInfo();
const c=id=>rows.find(v=>v.id===id);
function session(options={}){
 const calls=[],prompts=[],events=[];
 const s=createPersonalSession({confirm:async q=>(prompts.push(q),true),emit:v=>events.push(v),fetcher:async(u,i)=>(calls.push([u,i]),sse(standard)),...options});
 return {s,calls,prompts,events,open:async(id='openai',extra={})=>({provider:id,...await s.configure({provider:id,key,endpoint:c(id).endpoint,...extra})})};
}
test('10 existing remote chat routes; 10 catalogs; no Ollama or credential fields',()=>{
 assert.equal(rows.length,10);assert.equal(rows.filter(r=>r.discovery).length,10);
 for(const r of rows){assert.deepEqual(Object.keys(r).sort(),['approvedEndpoints','discovery','endpoint','id','label']);assert.equal(r.approvedEndpoints[0],r.endpoint);assert(r.approvedEndpoints.every(v=>new URL(v).origin===new URL(r.endpoint).origin));assert.equal(configs.find(v=>v.id===r.id).url,r.endpoint);}
});
for(const r of rows)test('personal chat wires only '+r.id+' with exact origin, model and personal key',async()=>{
 let call;
 const {s,open,prompts}=session({fetcher:async(u,i)=>{call=[u,i];return sse(r.id==='gemini'?'data: {"candidates":[{"content":{"parts":[{"text":"hello"}]},"finishReason":"STOP"}]}\n\n':r.id==='anthropic'?'data: {"type":"content_block_delta","delta":{"text":"hello"}}\n\ndata: {"type":"message_stop"}\n\n':standard);}});
 const h=await open(r.id),model='my-chosen-model';
 assert.deepEqual(Object.keys(h).sort(),['handle','provider']);assert(!JSON.stringify(prompts).includes(key));assert(!call);
 assert.deepEqual(await s.send({...h,model,messages}),{text:'hello',model});
 const [url,i]=call;assert.equal(url,r.id==='gemini'?r.endpoint+model+':streamGenerateContent?alt=sse':r.endpoint);
 assert.equal(i.redirect,'error');assert.equal(i.credentials,'omit');assert.equal(i.cache,'no-store');assert.equal(i.referrerPolicy,'no-referrer');assert(!url.includes(key));assert(!i.body.includes(key));
 if(r.id==='gemini'){assert.equal(i.headers['x-goog-api-key'],key);assert.equal(i.headers.Authorization,undefined);}
 else if(r.id==='anthropic'){assert.equal(i.headers['x-api-key'],key);assert.equal(i.headers.Authorization,undefined);}
 else assert.equal(i.headers.Authorization,'Bearer '+key);
});
test('no secret sent on typing, setup or rejection; native consent required',async()=>{
 let n=0;const v=session({confirm:()=>false,fetcher:()=>{n++;throw Error('unexpected');}});
 await assert.rejects(v.open(),/not approved/);assert.equal(n,0);
});
test('accept the provider approved base URI as an alias, never a network destination',async()=>{
 const v=session();await v.s.send({...await v.open('openai',{endpoint:'https://api.openai.com/v1'}),model:'x',messages});
 assert.equal(v.calls[0][0],c('openai').endpoint);assert.equal(v.prompts[0].endpoint,c('openai').endpoint);
});
test('reject unapproved strings, provider-origin swaps, private and redirect destinations before consent',async()=>{
 const v=session();for(const bad of [c('groq').endpoint,'https://example.test','http://127.0.0.1:80','https://127.0.0.1','https://localhost','https://api.openai.com:443/v1','https://api.openai.com/v1?a=b',c('openai').endpoint+'#x','https://foo@api.openai.com/v1','https://api.openai.com/v1/%2e%2e/v1','https://api.openai.com.evil.invalid/v1','https://api.openai.com/v1/anything'])await assert.rejects(v.open('openai',{endpoint:bad}));
 for(const bad of ['','key\r\nInjected: x','x'.repeat(4097)])await assert.rejects(v.open('openai',{key:bad}));
 await assert.rejects(v.s.configure({key,provider:'ollama',endpoint:'http://127.0.0.1:11434/v1/chat/completions'}));
 assert.equal(v.prompts.length,0);assert.equal(v.calls.length,0);
});
test('model, headers, payload/URL overrides and credential injection fail closed',async()=>{
 const v=session(),h=await v.open();for(const extra of [{model:'../x'},{messages:[]},{key:'different'},{headers:{}},{url:'https://elsewhere.invalid'},{handle:'fake'},{provider:'groq'}])await assert.rejects(v.s.send({...h,model:'m',messages,...extra}));
 const g=await v.open('gemini');for(const model of ['models/foo','name:op','a/../../x'])await assert.rejects(v.s.send({...g,model,messages}));
 assert.equal(v.calls.length,0);
});
test('personal discovery can list a chosen user model absent from managed allowlist; immutable adapter origin',async()=>{
 let url,headers;const v=session({fetcher:async(u,i)=>{url=u;headers=i.headers;return Response.json({models:[{name:'models/account-only',supportedGenerationMethods:['generateContent']},{name:'models/embed',supportedGenerationMethods:['embedContent']},{name:'models/not/chat',supportedGenerationMethods:['generateContent']} ]});}});
 assert.deepEqual(await v.s.discover(await v.open('gemini')),{models:['account-only'],partial:false});assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models');assert.equal(headers['x-goog-api-key'],key);
});
test('unavailable catalog leaves manual credentials usable',async()=>{
 const v=session(),h=await v.open('together');await assert.rejects(v.s.discover(h),/unreadable/);assert.equal(v.calls.length,1);assert.equal((await v.s.send({...h,model:'org/mod',messages})).text,'hello');
});
test('catalog bounded to 128, indicates truncation',async()=>{
 const v=session({fetcher:async()=>Response.json({data:Array.from({length:200},(_,i)=>({id:'m'+i}))})});const result=await v.s.discover(await v.open());assert.equal(result.models.length,128);assert.equal(result.partial,true);
});
test('no secret/provider error body in IPC failure',async()=>{
 const v=session({fetcher:async()=>new Response('bad '+key,{status:401})}),h=await v.open();
 await assert.rejects(v.s.send({...h,messages,model:'x'}),e=>e.message==='Provider request failed (HTTP 401).');await assert.rejects(v.s.discover(h),e=>!e.message.includes(key));
});
test('session replacement, forgetting, navigation/quit, wrong-window handles invalidate access',async()=>{
 const a=session(),b=session(),h=await a.open(),other=await b.open();await assert.rejects(a.s.send({...other,model:'x',messages}));const h2=await a.open();await assert.rejects(a.s.send({...h,model:'x',messages}));assert(a.s.forget(h2));await assert.rejects(a.s.discover(h2));const h3=await a.open();a.s.expire();await assert.rejects(a.s.send({...h3,messages,model:'x'}));assert.deepEqual(a.calls,[]);
});
test('Stop aborts active send, not another profile, and never retries',async()=>{
 const v=session({fetcher:async(_u,i)=>new Promise((_r,j)=>i.signal.addEventListener('abort',()=>j(Error('abort')),{once:true}))}),h=await v.open();
 const p=v.s.send({...h,messages,model:'x'});assert.equal(v.s.stop(h),true);await assert.rejects(p,/stopped/);assert.equal(v.s.stop(h),false);
});
test('navigation while native approval dialog pending cannot create a new key grant',async()=>{
 let done;const v=session({confirm:()=>new Promise(r=>done=r)});const p=v.open();v.s.expire();done(true);await assert.rejects(p,/ended/);assert.equal(v.calls.length,0);
});
test('no personal mode or key accepted by managed web and desktop HTTP handlers',async()=>{
 for(const desktopModels of [false,true]){
  let code,called=false;const res={setHeader(){},status(n){code=n;return this;},json(){}};
  await handleChat({method:'POST',headers:{'content-type':'application/json'},body:{provider:'openai',key,endpoint:c('openai').endpoint,model:'a',messages}},res,{env:{},accessCheck:()=>({ok:true}),desktopModels,fetcher:()=>{called=true;}});
  assert.equal(code,400);assert.equal(called,false);
 }
});
test('personal module packaged, frame and lifecycle guards present (source checks only)',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');const main=read('desktop/main.cjs'),preload=read('desktop/chat-preload.cjs');
 assert(JSON.parse(read('desktop/package.json')).build.extraResources.some(r=>r.filter?.includes('personal-provider-session.mjs')));
 assert.match(main,/if\(!isWorkspaceSender\(event\)\|\|args.length/);assert.match(main,/isMainFrame&&!details.isSameDocument\)\{clearPersonal\(\)/);
 assert.match(preload,/ipcRenderer\.removeListener\('omh:personal:delta'/);
});

test('a failed upstream never silently retries or switches the account, model or provider',async()=>{
 let count=0;const v=session({fetcher:async()=>{count++;return new Response('',{status:503});}});const a=await v.open('gemini');
 await assert.rejects(v.s.send({...a,model:'my-model',messages}),/HTTP 503/);assert.equal(count,1);
});
test('overlapping configure prompts cannot resurrect stale credentials',async()=>{
 const confirmations=[];const v=session({confirm:()=>new Promise(r=>confirmations.push(r))});
 const old=v.open(),current=v.open('openai',{key:'fixture-second'});confirmations[1](true);const h=await current;
 confirmations[0](true);await assert.rejects(old,/changed/);await v.s.send({...h,model:'m',messages});
 assert.equal(v.calls[0][1].headers.Authorization,'Bearer fixture-second');
});
test('a cancelled native reconfiguration preserves existing approved profile',async()=>{
 let yes=true;const v=session({confirm:()=>yes});
 const old=await v.open();yes=false;await assert.rejects(v.open('openai',{key:'fixture-rejected'}));await v.s.send({...old,messages,model:'manual'});
 assert.equal(v.calls[0][1].headers.Authorization,'Bearer '+key);
});

test('custom base and operation share one confirmed key, catalog and chat destination',async()=>{
 const base='https://api.fixture.net:9443/team/v1';
 for(const endpoint of [base,base+'/',base+'/chat/completions']){
  const calls=[];
  const v=session({fetcher:async(url,init)=>{
   calls.push(url);
   assert.equal(init.headers.Authorization,'Bearer '+key);
   assert.equal(init.redirect,'error');
   if(init.method==='GET')return Response.json({data:[{id:'team/model'},{id:key}]});
   assert.equal(JSON.parse(init.body).model,'team/model');
   return sse(standard);
  }});
  const provider='custom';
  const h={provider,...await v.s.configure({provider,endpoint,key})};
  assert.equal(v.prompts[0].endpoint,base+'/chat/completions');
  assert.deepEqual((await v.s.discover(h)).models,['team/model']);
  assert.equal((await v.s.send({...h,model:'team/model',messages})).text,'hello');
  assert.deepEqual(calls,[base+'/models',base+'/chat/completions']);
  assert.equal(v.s.forget(h),true);
  await assert.rejects(v.s.discover(h));
 }
 const v=session();
 for(const endpoint of ['http://example.org','https://a@example.org',base+'?x',base+'#x',base+'/../a',base+'/%2e',base+'/models'])
  await assert.rejects(v.s.configure({provider:'custom',key,endpoint}));
 assert.equal(v.prompts.length,0);
});
