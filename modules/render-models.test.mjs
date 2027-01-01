import test from 'node:test';
import assert from 'node:assert/strict';
import {configs} from '../lib/provider-config.mjs';
import {canList,policyFor,listNamedModels,listCustomModels,modelReceipt} from '../lib/render-models.mjs';
const config=id=>configs.find(c=>c.id===id);
const key='inert-catalog-key';
const signal=()=>new AbortController().signal;
test('missing, blank or malformed result model shows requested selection rather than provider default',()=>{
 for(const value of [undefined,null,'','  ',{},'invalid value'])assert.equal(modelReceipt(value,'gemini-selected'),'Requested gemini-selected');
 assert.equal(modelReceipt('gemini-actual','gemini-selected'),'gemini-actual');
});
test('fixed catalog transports: visitor credentials scoped to exact origin and protocol, no chat',async()=>{
 for(const [provider,url,header] of [
  ['gemini','https://generativelanguage.googleapis.com/v1beta/models?pageSize=100','x-goog-api-key'],
  ['openai','https://api.openai.com/v1/models','Authorization'],
  ['zai','https://api.z.ai/api/paas/v4/models','Authorization'],
  ['together','https://api.together.xyz/v1/models','Authorization'],
  ['qwen','https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models','Authorization'],
  ['groq','https://api.groq.com/openai/v1/models','Authorization'],
  ['anthropic','https://api.anthropic.com/v1/models?limit=100','x-api-key'],
  ['moonshot','https://api.moonshot.ai/v1/models','Authorization'],
  ['deepseek','https://api.deepseek.com/models','Authorization'],
  ['openrouter','https://openrouter.ai/api/v1/models/user','Authorization']]){
  const c=config(provider);let calls=0;
  const got=await listNamedModels(c,key,[c.fallback],signal(),async(u,o)=>{
   calls++;assert.equal(u,url);assert.equal(o.method,'GET');assert.equal(o.body,undefined);
   assert.equal(o.redirect,'error');assert.equal(o.credentials,'omit');assert.equal(o.referrerPolicy,'no-referrer');
   assert.equal(o.headers[header],header==='Authorization'?'Bearer '+key:key);
   const data=provider==='gemini'?{models:[{name:'models/'+c.fallback,supportedGenerationMethods:['generateContent']},{name:'models/gemini-embed',supportedGenerationMethods:['embedContent']}]}:{data:[{id:c.fallback},{id:'unapproved'},{id:'<invalid>'},{id:c.fallback}]};
   return Response.json(data);
  });assert.deepEqual(got,{models:[c.fallback],partial:false});assert.equal(calls,1);
 }
});
test('configured and manual modes have no secret discovery or unrestricted transport',async()=>{
 for(const id of ['hosted-gemini','ollama','custom','unknown','constructor'])assert.equal(canList(id),false,id);
 const c=config('gemini');assert.deepEqual(policyFor(c,{}),[c.fallback]);
 assert.deepEqual(policyFor(c,{OMH_PUBLIC_GEMINI_MODELS:'gemini-second,gemini-second'}),[c.fallback,'gemini-second']);
 for(const invalid of ['gpt-wrong',' gemini-foo,','gemini-', 'a'.repeat(100)])
  assert.throws(()=>policyFor(c,{OMH_PUBLIC_GEMINI_MODELS:invalid}));
 const never=()=>assert.fail('unexpected transport');
 await assert.rejects(listNamedModels({...c,url:'https://other.example/api'},key,[],signal(),never));
 await assert.rejects(listCustomModels('https://api.not-approved.org/v1/chat/completions',['https://api.openai.com'],key,signal(),never));
});
test('custom catalog preserves approved origin, API prefix and explicit key; reports partial pages',async()=>{
 const endpoint='https://fixture.provider.net/gateway/v1/chat/completions';
 const got=await listCustomModels(endpoint,['https://fixture.provider.net'],key,signal(),async(url,opts)=>{
  assert.equal(url,'https://fixture.provider.net/gateway/v1/models');assert.equal(opts.method,'GET');
  assert.equal(opts.headers.Authorization,'Bearer '+key);assert.equal(opts.redirect,'error');
  return Response.json({has_more:true,data:[{id:'model-1'},{id:'model-1'},{id:'bad value'}]});
 });assert.deepEqual(got,{models:['model-1'],partial:true});
});
test('bad HTTP, JSON, empty and oversized catalog never return model or echo secret',async()=>{
 const c=config('openai');
 for(const stream of [()=>new Response(key,{status:503}),()=>new Response(key),()=>Response.json({notModels:key}),
  ()=>new Response('x'.repeat(1024*1024+1)),()=>Response.json({data:Array.from({length:5001},()=>({id:'gpt-x'}))})])
  await assert.rejects(listNamedModels(c,key,['gpt-x'],signal(),async()=>stream()),err=>!String(err).includes(key));
 const got=await listNamedModels(c,key,[c.fallback],signal(),async()=>Response.json({data:[]}));
 assert.deepEqual(got.models,[]);
});

test('Together array catalogs enforce policy and custom catalogs cannot echo the key as an ID',async()=>{
 const result=await listNamedModels(config('together'),key,['approved'],signal(),
  async()=>Response.json([{id:'approved'},{id:'other'}]));
 assert.deepEqual(result.models,['approved']);
 const custom=await listCustomModels('https://fixture.provider.net/v1/chat/completions',['https://fixture.provider.net'],key,signal(),
  async()=>Response.json({data:[{id:key},{id:'echo-'+key},{id:'correct'}]}));
 assert.deepEqual(custom.models,['correct']);
});
