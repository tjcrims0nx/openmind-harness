import test from 'node:test';
import assert from 'node:assert/strict';
import {generateGeminiTurn} from '../lib/native-gemini.mjs';
const input={contents:[{role:'user',parts:[{text:'Hello'}]}],system:'Read only.'};
const env={GEMINI_API_KEY:'test-credential',OMH_CHAT_GEMINI_MODEL:'test-model'};
const result=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
test('native Gemini uses fixed endpoint, scoped credentials and no redirects',async()=>{
 const answer=await generateGeminiTurn(input,{env,fetchImpl:async(url,options)=>{
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers['x-goog-api-key'],env.GEMINI_API_KEY);
  assert.deepEqual(JSON.parse(options.body).systemInstruction,{parts:[{text:input.system}]});
  return result([{text:'internal',thought:true},{text:'Hello'}]);
 }});
 assert.equal(answer.text,'Hello');assert.deepEqual(answer.calls,[]);
});
test('function proposals preserve continuation content but do not execute',async()=>{
 const part={functionCall:{name:'omh_status',args:{},id:'call-1'},thoughtSignature:'opaque-signature'};
 const tools=[{name:'omh_status',description:'Read status',parameters:{type:'OBJECT',properties:{}}}];
 const answer=await generateGeminiTurn({...input,tools},{env,fetchImpl:async(url,options)=>{
  assert.deepEqual(JSON.parse(options.body).tools,[{functionDeclarations:tools}]);return result([part]);
 }});
 assert.deepEqual(answer.calls,[{name:'omh_status',args:{},id:'call-1'}]);
 assert.deepEqual(answer.content.parts,[part]);
});
test('unconfigured, cancelled, invalid and oversized turns fail closed',async()=>{
 let sent=0;const fetchImpl=async()=>{sent++;return result([{text:'ok'}]);};
 await assert.rejects(generateGeminiTurn(input,{env:{},fetchImpl}),/not configured/);
 await assert.rejects(generateGeminiTurn({...input,contents:[]},{env,fetchImpl}),/Invalid native/);
 await assert.rejects(generateGeminiTurn({...input,contents:[{role:'user',parts:[{text:'x'.repeat(140000)}]}]},{env,fetchImpl}),/request exceeds/);
 const controller=new AbortController();controller.abort(new Error('cancelled'));
 await assert.rejects(generateGeminiTurn(input,{env,fetchImpl,signal:controller.signal}),/cancelled/);
 assert.equal(sent,0);
 await assert.rejects(generateGeminiTurn(input,{env,fetchImpl:async()=>result([{functionCall:{name:'bad name',args:[]}}])}),/Invalid Gemini function/);
 await assert.rejects(generateGeminiTurn(input,{env,fetchImpl:async()=>new Response('x'.repeat(1048577))}),/response exceeds/);
 await assert.rejects(generateGeminiTurn(input,{env,fetchImpl:async()=>Response.json({candidates:[{finishReason:'MAX_TOKENS'}]})}),/did not complete/);
 await assert.rejects(generateGeminiTurn(input,{env,fetchImpl:async()=>{throw new Error(env.GEMINI_API_KEY);}}),{message:'Gemini transport failed'});
});
test('in-flight cancellation reaches provider transport',async()=>{
 const controller=new AbortController();
 const running=generateGeminiTurn(input,{env,signal:controller.signal,fetchImpl:async(url,{signal})=>new Promise((resolve,reject)=>{
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 })});
 controller.abort(new Error('cancelled in flight'));
 await assert.rejects(running,/cancelled in flight/);
});
