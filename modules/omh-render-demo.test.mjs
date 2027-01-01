import {spawnSync} from 'node:child_process';

import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import test from 'node:test';
import {createDemoServer} from '../scripts/omh-render-demo-server.mjs';

const token='a'.repeat(43);
const origin='https://demo.example';
const env={OMH_WEB_ACCESS_TOKEN:token,GEMINI_API_KEY:'test-provider-key',
 OMH_CHAT_GEMINI_MODEL:'gemini-test',RENDER_EXTERNAL_URL:origin};
const request={provider:'gemini',messages:[{role:'user',content:'hello'}]};
const frame=(text,finishReason)=>'data: '+JSON.stringify({candidates:[
 {content:{parts:[{text}]},...(finishReason?{finishReason}:{})}
]})+'\n\n';

async function fixture(t,opts={}){
 const root=await mkdtemp(join(tmpdir(),'omh-demo-test-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'assets'));
 for(const [path,data] of Object.entries({'index.html':'<title>OpenUI</title>','app-icon.webp':'icon',
  'OpenUI-LICENSE.txt':'license','assets/demo.js':'export {};'}))await writeFile(join(root,path),data);
 let calls=0;
 const server=await createDemoServer({root,env,fetcher:async (url,options)=>{
  calls++;
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:streamGenerateContent?alt=sse');
  assert.equal(options.headers['x-goog-api-key'],env.GEMINI_API_KEY);
  return new Response(frame('Hi')+frame(' there','STOP'));
 },...opts});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 const base='http://127.0.0.1:'+server.address().port;
 const get=(path='/api/chat',headers={})=>fetch(base+path,{headers});
 const post=(body=request,headers={},signal)=>fetch(base+'/api/chat',{method:'POST',
  body:JSON.stringify(body),signal,headers:Object.fromEntries(Object.entries({Origin:origin,'Content-Type':'application/json',
   Accept:'application/x-ndjson',Authorization:'Bearer '+token,...headers}).filter(([,v])=>v!==undefined))});
 return {get,post,calls:()=>calls};
}

test('BYOK list uses only personal key and approved returned model, sends require explicit allowed ID',async t=>{
 const calls=[];const visitor='explicit-visitor-key';const listed='gemini-fixture-alternate';
 const {get,post}=await fixture(t,{env:{...env,OMH_PUBLIC_BYOK:'1',OMH_PUBLIC_GEMINI:'1',OMH_PUBLIC_GEMINI_MODELS:listed},
  fetcher:async (url,opts)=>{
   calls.push([url,opts.method,opts.headers['x-goog-api-key']]);
   assert.equal(opts.headers['x-goog-api-key'],visitor);
   if(opts.method==='GET')return Response.json({models:[listed,'gemini-not-approved'].map(id=>({name:'models/'+id,supportedGenerationMethods:['generateContent']}))});
   assert.match(url,/gemini-fixture-alternate:streamGenerateContent/);
   return new Response(frame('Chosen','STOP'));
  }});
 const chat=await get();const config=await chat.json();assert.deepEqual(config.modelOptions.gemini.ids,['gemini-3.5-flash-lite',listed]);
 const base=new URL(chat.url).origin;const sendList=(body,add={})=>fetch(base+'/api/models',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+visitor,...add},body:JSON.stringify(body)});
 for(const data of [{provider:'hosted-gemini'},{provider:'gemini',url:'https://invalid.example'},{provider:'qwen',url:'https://invalid.example'},{provider:'ollama'}])
  assert.equal((await sendList(data)).status,400);
 assert.equal((await sendList({provider:'gemini'},{Origin:'https://unapproved.example'})).status,403);
 assert.equal((await sendList({provider:'gemini'},{Authorization:''})).status,401);
 assert.equal(calls.length,0);
 assert.deepEqual(await (await sendList({provider:'gemini'})).json(),{models:[listed],partial:false});
 assert.equal(calls.length,1);assert.equal(calls[0][1],'GET');
 for(const data of [{...request,model:'gemini-not-approved'},{...request,model:''},{...request,model:null},{...request,provider:'hosted-gemini',model:listed},{...request,model:listed,url:'https://invalid.example'}])
  assert.equal((await post(data,{Authorization:'Bearer '+visitor})).status,400);
 assert.equal(calls.length,1);
 const response=await post({...request,model:listed},{Authorization:'Bearer '+visitor});assert.equal(response.status,200);
 assert.deepEqual((await response.text()).trim().split('\n').map(JSON.parse).at(-1),{done:true,model:listed});
 assert.equal(calls.length,2);
});
test('public shell and health are served but chat and runtime routes are not public',async t=>{
 const {get,post,calls}=await fixture(t);
 const home=await get('/');
 assert.equal(home.status,200);
 assert.match(await home.text(),/OpenUI/);
 assert.match(home.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 assert.equal((await get('/healthz')).status,200);
 for(const path of ['/api/state','/api/session','/api/plugins/omjb','/api/mcp','/classic','/README.md','/assets/demo.js.map']){
  assert.equal((await get(path)).status,404,path);
 }
 assert.equal((await get()).status,401);
 assert.equal((await post(request,{Authorization:'Bearer wrong'})).status,401);
 assert.equal((await post(request,{Origin:'https://other.example'})).status,403);
 assert.equal((await post(request,{'Sec-Fetch-Site':'cross-site'})).status,403);
 const auth=await get('/api/chat',{Authorization:'Bearer '+token});
 assert.deepEqual(await auth.json(),{providers:[{id:'gemini',label:'Gemini',model:'gemini-test',available:true}]});
 assert.equal(calls(),0);
});

test('streams real protocol deltas and enforces provider, payload and daily limits',async t=>{
 const {post,calls}=await fixture(t,{env:{...env,OMH_DEMO_DAILY_LIMIT:'1'}});
 assert.equal((await post({...request,provider:'openrouter'})).status,400);
 assert.equal((await post({...request,model:'other'})).status,400);
 assert.equal((await post(request,{Accept:'application/json'})).status,415);
 assert.equal((await post({...request,messages:[{role:'user',content:'x'.repeat(25000)}]})).status,413);
 assert.equal((await post(request,{Origin:undefined})).status,403);
 assert.equal((await post(request,{Origin:undefined,Referer:'https://other.example/','Sec-Fetch-Site':'same-origin'})).status,403);
 const res=await post(request,{Origin:undefined,Referer:origin+'/','Sec-Fetch-Site':'same-origin'});
 assert.match(res.headers.get('content-type'),/application\/x-ndjson/);
 assert.deepEqual((await res.text()).trim().split('\n').map(JSON.parse),
  [{delta:'Hi'},{delta:' there'},{done:true,model:'gemini-test'}]);
 assert.equal((await post()).status,429);
 assert.equal(calls(),1);
});

test('stop aborts the in-flight provider request and releases the concurrency slot',async t=>{
 let onAborted;
 let startOpen;
 const aborted=new Promise(resolve=>{onAborted=resolve;});
 const open=new Promise(resolve=>{startOpen=resolve;});
 let count=0;
 const {post}=await fixture(t,{fetcher:async (_url,{signal})=>{
  if(++count>1)return new Response(frame('Next','STOP'));
  signal.addEventListener('abort',onAborted,{once:true});
  return new Response(new ReadableStream({
   start(controller){
    controller.enqueue(new TextEncoder().encode(frame('Partial')));
    const stop=()=>controller.error(new Error('Request aborted'));
    signal.addEventListener('abort',stop,{once:true});
    startOpen();
   }
  }));
 }});
 const controller=new AbortController();
 const response=await post(request,{},controller.signal);
 await open;
 const reader=response.body.getReader();
 assert.match(new TextDecoder().decode((await reader.read()).value),/Partial/);
 assert.equal((await post()).status,429);
 controller.abort();
 await Promise.race([aborted,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('No upstream abort')),2000);timer.unref();})]);
 await assert.rejects(reader.read());
 // Allow the aborted request's cleanup to finish before starting the next one.
 await new Promise(resolve=>setImmediate(resolve));
 const next=await post();
 assert.equal(next.status,200);
 assert.match(await next.text(),/Next/);
});

test('startup fails closed without the required secret, model and origin',async ()=>{
 await assert.rejects(createDemoServer({env:{...env,OMH_WEB_ACCESS_TOKEN:'short'}}),/random/);
 await assert.rejects(createDemoServer({env:{...env,OMH_CHAT_GEMINI_MODEL:'arbitrary-model'}}),/explicitly/);
 await assert.rejects(createDemoServer({env:{...env,RENDER_EXTERNAL_URL:'http://demo.example'}}),/origin/);
});

test('the exact Render start command runs the entrypoint and reports invalid configuration',()=>{
 const script=fileURLToPath(new URL('../scripts/omh-render-demo.mjs',import.meta.url));
 const result=spawnSync(process.execPath,[script],{encoding:'utf8',timeout:5000,
  env:{RENDER_EXTERNAL_URL:origin}});
 assert.ifError(result.error);
 assert.equal(result.status,1);
 assert.match(result.stdout,/Starting OMH Render demo with Node/);
 assert.match(result.stderr,/Set a random OMH_WEB_ACCESS_TOKEN/);
});

test('public BYOK accepts no shared credential, isolates provider keys and allows no desktop routes',async t=>{
 const seen=[];
 const {get,post}=await fixture(t,{
  env:{...env,OMH_PUBLIC_BYOK:'1'},
  fetcher:async (url,options)=>{
   seen.push([url,options.headers['x-goog-api-key'],options.headers.Authorization,options.redirect]);
   if(url.startsWith('https://generativelanguage.googleapis.com/'))return new Response(frame('Gemini reply','STOP'));
   return new Response('data: '+JSON.stringify({choices:[{delta:{content:'OpenAI reply'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  },
 });
 const list=await (await get()).json();
 assert.ok(list.providers.some(p=>p.id==='gemini'));
 assert.ok(list.providers.some(p=>p.id==='openai'));
 assert.ok(list.providers.every(p=>!p.available&&p.id!=='ollama'));
 assert.equal((await get('/api/session')).status,404);
 assert.equal((await get('/api/state')).status,404);
 assert.equal((await post(request,{Authorization:undefined})).status,401);
 assert.equal((await post(request,{Authorization:'Bearer short'})).status,401);
 assert.equal((await post({...request,provider:'ollama'},{Authorization:'Bearer test-rejected-key'})).status,400);
 assert.equal((await post({...request,endpoint:'https://example.invalid/'},{Authorization:'Bearer test-rejected-key'})).status,400);
 assert.equal((await post(request,{Origin:'https://other.example',Authorization:'Bearer test-rejected-key'})).status,403);
 assert.deepEqual(seen,[]);
 const gemini=await post(request,{Authorization:'Bearer test-visitor-gemini'});
 const openai=await post({...request,provider:'openai'},{Authorization:'Bearer test-visitor-openai'});
 assert.match(await gemini.text(),/"done":true/);
 assert.match(await openai.text(),/"done":true/);
 assert.equal(seen.length,2);
 assert.deepEqual(seen[0],['https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse','test-visitor-gemini',undefined,'error']);
 assert.deepEqual(seen[1],['https://api.openai.com/v1/chat/completions',undefined,'Bearer test-visitor-openai','error']);
});

test('BYOK credentials never appear in provider-failure output or responses',async t=>{
 const secret='test-visitor-no-logs-sentinel';
 let attempt=0;
 const {post}=await fixture(t,{env:{...env,OMH_PUBLIC_BYOK:'1'},fetcher:async (_url,opts)=>{
  assert.equal(opts.headers['x-goog-api-key'],secret);
  if(++attempt===1)return new Response(JSON.stringify({error:secret}),{status:401});
  const failure=Error(secret);
  failure.name=secret;
  throw failure;
 }});
 const output=[];
 for(const method of ['log','info','warn','error']){
  const original=console[method];
  console[method]=(...args)=>output.push(args.map(String).join(' '));
  t.after(()=>{console[method]=original;});
 }
 for(let i=0;i<2;i++){
  const response=await post(request,{Authorization:'Bearer '+secret});
  assert.equal(response.status,502);
  assert.doesNotMatch(await response.text(),new RegExp(secret));
  assert.doesNotMatch(JSON.stringify([...response.headers]),new RegExp(secret));
 }
 assert.equal(attempt,2);
 assert.deepEqual(output,[]);
});

test('shared Gemini is opt-in, never returns the server key, and has a separate quota from BYOK',async t=>{
 const secret='test-shared-gemini-server-key';
 const seen=[];
 const hosted={...request,provider:'hosted-gemini'};
 const {get,post}=await fixture(t,{
  env:{...env,OMH_PUBLIC_BYOK:'1',OMH_PUBLIC_GEMINI:'1',OMH_PUBLIC_GEMINI_DAILY_LIMIT:'1',GEMINI_API_KEY:secret},
  fetcher:async (_url,{headers})=>{
   seen.push(headers['x-goog-api-key']);
   return new Response(frame('Hello','STOP'));
  },
 });
 const list=await (await get()).text();
 assert.match(list,/"id":"hosted-gemini"/);
 assert.doesNotMatch(list,new RegExp(secret));
 assert.equal((await post(hosted,{Authorization:'Bearer test-visitor-cannot-use-shared-header'})).status,400);
 assert.equal((await post(request,{Authorization:undefined})).status,401);
 const shared=await post(hosted,{Authorization:undefined});
 assert.equal(shared.status,200);
 const streamed=await shared.text();
 assert.match(streamed,/"done":true/);
 assert.doesNotMatch(streamed,new RegExp(secret));
 const capped=await post(hosted,{Authorization:undefined});
 assert.equal(capped.status,429);
 assert.doesNotMatch(await capped.text(),new RegExp(secret));
 const own=await post(request,{Authorization:'Bearer test-visitor-own-key'});
 assert.equal(own.status,200);
 assert.match(await own.text(),/"done":true/);
 assert.deepEqual(seen,[secret,'test-visitor-own-key']);
 const disabled=await fixture(t,{env:{...env,OMH_PUBLIC_BYOK:'1'}});
 assert.equal((await disabled.post(hosted,{Authorization:undefined})).status,503);
 assert.doesNotMatch(await (await disabled.get()).text(),/"id":"hosted-gemini"/);
});

test('Render forwards approved TXT, PDF and PNG attachments only to the chosen provider and bounds uploads',async t=>{
 const received=[];
 const {post,get}=await fixture(t,{env:{...env,OMH_PUBLIC_BYOK:'1'},fetcher:async (url,options)=>{
  received.push({url,key:options.headers['x-goog-api-key'],payload:JSON.parse(options.body)});
  return new Response(frame('Files received','STOP'));
 }});
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwAB/2+l18kAAAAASUVORK5CYII=','base64');
 const files=[
  {name:'selected.txt',type:'text/plain',data:Buffer.from('selected content').toString('base64')},
  {name:'report.pdf',type:'application/pdf',data:Buffer.from('%PDF-1.4\n%%EOF').toString('base64')},
  {name:'photo.png',type:'image/png',data:png.toString('base64')},
 ];
 const upload={provider:'gemini',messages:[{role:'user',content:'Read these attachments',attachments:files}]};
 const auth={Authorization:'Bearer test-visitor-upload-key'};
 assert.equal((await post(upload,{...auth,Origin:'https://other.example'})).status,403);
 assert.equal((await post(upload,{Authorization:undefined})).status,401);
 const bad={...files[2],data:Buffer.from('not an image').toString('base64')};
 assert.equal((await post({...upload,messages:[{role:'user',content:'',attachments:[bad]}]},auth)).status,400);
 assert.equal((await post({...upload,messages:[{role:'user',content:'',attachments:[{...files[0],data:'a'.repeat(1440000)}]}]},auth)).status,413);
 assert.equal(received.length,0);
 const response=await post(upload,auth);
 assert.equal(response.status,200);
 const output=await response.text();
 assert.match(output,/"done":true/);
 assert.doesNotMatch(output,/test-visitor-upload-key/);
 assert.equal(received.length,1);
 assert.equal(received[0].key,'test-visitor-upload-key');
 assert.match(received[0].url,/^https:\/\/generativelanguage\.googleapis\.com\//);
 const {parts}=received[0].payload.contents[0];
 assert.ok(parts.some(p=>p.text==='File: selected.txt\nselected content'));
 assert.deepEqual(parts.filter(p=>p.inlineData).map(p=>p.inlineData),files.slice(1).map(f=>({mimeType:f.type,data:f.data})));
 assert.equal((await get('/api/python')).status,404);
});

test('public custom provider advertises exact trusted origins without server relay',async t=>{
 const env={OMH_PUBLIC_BYOK:'1',OMH_DEMO_ORIGIN:origin,OMH_PUBLIC_CUSTOM_ORIGINS:'https://api.fixture.net'};
 const {get,post,calls}=await fixture(t,{env});
 const shell=await get('/');
 assert.equal(shell.status,200);
 const csp=shell.headers.get('content-security-policy');
 assert.ok(csp.includes("connect-src 'self' https://api.openai.com https://api.groq.com https://api.fixture.net;"));
 assert.ok(!csp.includes('connect-src https:'));
 assert.ok(shell.headers.get('permissions-policy').includes('local-network=()'));
 const discovery=await get();
 const {customOrigins}=await discovery.json();
 assert.deepEqual(customOrigins,['https://api.openai.com','https://api.groq.com','https://api.fixture.net']);
 const response=await post({provider:'custom-compatible',messages:[{role:'user',content:'hello'}],endpoint:'https://api.fixture.net/v1/chat/completions'});
 assert.notEqual(response.status,200);
 assert.equal(calls(),0);
});

test('Anthropic Messages selector uses only existing fixed route, official request format and isolated personal key',async t=>{
 const seen=[];
 const env={OMH_PUBLIC_BYOK:'1',OMH_DEMO_ORIGIN:origin,ANTHROPIC_API_KEY:'never-use-host-key'};
 const fetcher=async(url,init)=>{
  seen.push({url,headers:init.headers,body:JSON.parse(init.body),redirect:init.redirect});
  const event=value=>'data: '+JSON.stringify(value)+'\n\n';
  return new Response(event({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Fixture reply'}})+event({type:'message_stop'}),{headers:{'Content-Type':'text/event-stream'}});
 };
 const {get,post}=await fixture(t,{env,fetcher});
 const discovery=await (await get()).json();
 assert.deepEqual(discovery.customAnthropicModels,['claude-haiku-4-5','claude-sonnet-4-6','claude-opus-4-6']);
 assert.deepEqual(discovery.customOrigins,['https://api.openai.com','https://api.groq.com']);
 const body={provider:'custom-anthropic-messages',model:'claude-sonnet-4-6',messages:[{role:'user',content:'Hello'}]};
 const headers={Authorization:'Bearer inert-personal-key'};
 for(const invalid of [
  {...body,endpoint:'https://api.fixture.net/v1/messages'},
  {...body,headers:{'x-api-key':'bad'}},
  {...body,model:'claude-other'},
  {...body,model:null},
  {...body,messages:[{role:'user',content:'Hello',attachments:[]}]},
  {...body,provider:'anthropic'},
 ])assert.equal((await post(invalid,headers)).status,400);
 assert.equal((await post(body,{Authorization:undefined})).status,401);
 assert.equal((await post(body,{...headers,Origin:'https://other.example'})).status,403);
 assert.equal(seen.length,0);
 const response=await post(body,headers);
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-type'),/application\/x-ndjson/);
 const events=(await response.text()).trim().split('\n').map(JSON.parse);
 assert.deepEqual(events,[{delta:'Fixture reply'},{done:true,model:'claude-sonnet-4-6'}]);
 assert.deepEqual(seen[0],{url:'https://api.anthropic.com/v1/messages',headers:{'Content-Type':'application/json','x-api-key':'inert-personal-key','anthropic-version':'2023-06-01'},redirect:'error',body:{model:'claude-sonnet-4-6',max_tokens:1024,messages:[{role:'user',content:'Hello'}],stream:true,system:'Answer in Markdown. Do not include remote images.'}});
 // Named Anthropic stays on the original configured default, not custom choices or previous keys.
 const named=await post({provider:'anthropic',messages:[{role:'user',content:'Second'}]},{Authorization:'Bearer inert-second-key'});
 assert.equal(named.status,200);
 assert.deepEqual((await named.text()).trim().split('\n').map(JSON.parse).at(-1),{done:true,model:'claude-haiku-4-5'});
 assert.equal(seen.length,2);
 assert.equal(seen[1].url,'https://api.anthropic.com/v1/messages');
 assert.equal(seen[1].headers['x-api-key'],'inert-second-key');
 assert.equal(seen[1].body.model,'claude-haiku-4-5');
 assert.ok(!JSON.stringify(discovery).includes('key'));
});
