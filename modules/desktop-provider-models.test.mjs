import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {configs,safeModel,configured} from '../lib/provider-config.mjs';
import {approvedModels,desktopProviders,discoverApprovedModels} from '../lib/provider-models.mjs';
import {handleChat} from '../lib/omh-chat.mjs';
const by=id=>configs.find(c=>c.id===id);
const result=doc=>new Response(JSON.stringify(doc),{headers:{'Content-Type':'application/json'}});
const c=by('gemini');
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'default',OMH_CHAT_GEMINI_MODEL_ALLOWLIST:'manual,new'};
async function route(body,{desktopModels=true,fetcher=()=>assert.fail('unexpected network request'),access=true,env:runtime=env,streamResponse}={}){
 const res={setHeader(){},status(code){this.code=code;return this;},json(doc){this.doc=doc;return this;}};
 await handleChat({method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},body},res,{env:runtime,accessCheck:()=>({ok:access,status:access?200:401}),desktopModels,fetcher,streamResponse});
 return res;
}
test('defaults, malformed explicit selections and operator policy are distinct',()=>{
 assert.equal(safeModel({},c),c.fallback);
 for(const bad of ['',null,{},'a\n','foo/../bar','a?b','openrouter/free ','foo//bar']){
  const e={...env,OMH_CHAT_GEMINI_MODEL:bad};assert.equal(safeModel(e,c),undefined);assert.equal(configured(e,c),false);assert.deepEqual(approvedModels(e,c),[]);
 }
 assert.deepEqual(approvedModels(env,c),['default','manual','new']);
 for(const raw of ['manual,',Array(34).fill('manual').join(','),'other/../model','manual, new'])
  assert.deepEqual(approvedModels({...env,OMH_CHAT_GEMINI_MODEL_ALLOWLIST:raw},c),['default']);
 assert.deepEqual(approvedModels(env,by('anthropic')),[by('anthropic').fallback]);
});
test('GET never discovers, discloses a credential, or changes remote response shape',async()=>{
 const local=await route();assert.equal(local.doc.providers.length,11);assert(!JSON.stringify(local.doc).includes('fixture-only'));
 assert.deepEqual(local.doc.providers.find(p=>p.id==='gemini').models,['default','manual','new']);
 const remote=await route(undefined,{desktopModels:false});assert(!remote.doc.providers.some(p=>'models'in p||'discovery'in p));
 for(const p of desktopProviders(env))assert.equal(p.discovery,p.id!=='ollama');
});
test('Gemini explicitly lists only permitted generation models, on the exact origin, and keeps credentials out of results',async()=>{
 const seq=[]; const mock=async(url,init)=>{
  seq.push(url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
  assert.equal(new URL(url).origin,'https://generativelanguage.googleapis.com');assert(!url.includes('fixture-only'));assert.equal(init.headers['x-goog-api-key'],'fixture-only');
  const item=(id,method)=>({name:'models/'+id,supportedGenerationMethods:[method]});
  return seq.length===1?result({models:[item('manual','embedContent'),item('new','generateContent'),item('operator-private','generateContent')],nextPageToken:'page+/&?'}):result({models:[item('default','generateContent')]});
 };
 const reply=await route({operation:'discover-models',provider:'gemini'},{fetcher:mock});assert.equal(reply.code,200);
 assert.deepEqual(reply.doc,{models:['new','default'],partial:false});assert.equal(seq.length,2);assert.equal(new URL(seq[1]).searchParams.get('pageToken'),'page+/&?');
});
for(const [id,url] of [['qwen','https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models'],['zai','https://api.z.ai/api/paas/v4/models'],['together','https://api.together.xyz/v1/models'],['openai','https://api.openai.com/v1/models'],['deepseek','https://api.deepseek.com/models'],['groq','https://api.groq.com/openai/v1/models'],['openrouter','https://openrouter.ai/api/v1/models/user'],['moonshot','https://api.moonshot.ai/v1/models'],['anthropic','https://api.anthropic.com/v1/models']]){
 test(id+' uses only the fixed same-origin catalog and scoped auth',async()=>{
  const cfg=by(id),e={[cfg.key]:'fixture-'+id};
  const reply=await discoverApprovedModels(e,cfg,async(dest,init)=>{
   assert.equal(dest,url);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.body,undefined);
   if(id==='anthropic'){assert.equal(init.headers['anthropic-version'],'2023-06-01');assert.equal(init.headers['x-api-key'],e[cfg.key]);}
   else assert.equal(init.headers.Authorization,'Bearer '+e[cfg.key]);
   return result({data:[{id:cfg.fallback},{id:'not-allowed'}]});
  });assert.deepEqual(reply,{models:[cfg.fallback],partial:false});
 });
}
test('model is revalidated at send, discovery cannot select an arbitrary model or accept a target',async()=>{
 const message={provider:'gemini',messages:[{role:'user',content:'test'}]};
 for(const model of ['manual ',null,'operator-private','',{},'manual#url',by('openai').fallback])assert.equal((await route({...message,model})).code,400);
 assert.equal((await route({...message,model:'manual'},{desktopModels:false})).code,400);
 assert.equal((await route({provider:'gemini',operation:'discover-models',url:'https://other.invalid'})).code,400);
 assert.equal((await route({provider:'gemini',operation:'discover-models'},{access:false})).code,401);
 const ok=await route({...message,model:'manual'},{fetcher:async(url,init)=>{
  assert.match(url,/\/manual:generateContent$/);assert.equal(init.headers['x-goog-api-key'],'fixture-only');return result({candidates:[{content:{parts:[{text:'fixture reply'}]}}]});
 }});assert.equal(ok.code,200);assert.equal(ok.doc.model,'manual');
});
test('HTTP failures, invalid catalogs and oversized results do not leak diagnostics or become generation requests',async()=>{
 for(const response of [()=>new Response('fixture-only',{status:503}),()=>result({data:[]}),()=>result({models:Array(4097).fill({})}),()=>result({models:[],pad:'x'.repeat(524288)})]){
  const r=await route({provider:'gemini',operation:'discover-models'},{fetcher:async()=>response()});
  assert.equal(r.code,502);assert(!JSON.stringify(r.doc).includes('fixture-only'));
 }
});
test('pagination is bounded and does not accept provider-supplied destinations',async()=>{
 let calls=0;const r=await discoverApprovedModels(env,c,async url=>{calls++;assert.equal(new URL(url).hostname,'generativelanguage.googleapis.com');return result({models:[],nextPageToken:'https://elsewhere.invalid/'+calls});});
 assert.equal(calls,4);assert.deepEqual(r,{models:[],partial:true});
});

test('errors distinguish an unavailable service from key or permission failures without forwarding raw diagnostics',async()=>{
 for(const [status,word] of [[401,'credential'],[403,'permission'],[404,'did not provide'],[405,'did not provide'],[429,'busy'],[503,'busy']]){
  const r=await route({provider:'gemini',operation:'discover-models'},{fetcher:async()=>new Response('never echo me',{status})});
  assert.equal(r.code,502);assert.ok(r.doc.error.includes(word));assert.ok(!r.doc.error.includes('never echo me'));
 }
});

test('closing the client cancels a catalog and prevents subsequent pages or writes',async()=>{
 const client=new EventEmitter();let calls=0,observed;
 const r=await route({operation:'discover-models',provider:'gemini'},{streamResponse:client,fetcher:async(_,init)=>{
  calls++;observed=init.signal;client.emit('close');return result({models:[],nextPageToken:'another-page'});
 }});
 assert.equal(calls,1);assert(observed.aborted);assert.equal(r.code,undefined);assert.equal(client.listenerCount('close'),0);
});
