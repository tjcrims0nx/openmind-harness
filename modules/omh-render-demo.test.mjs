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
