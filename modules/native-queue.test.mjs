import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskQueue} from './task-queue.mjs';
import {makeHandlers} from './queue-handlers.mjs';
const root=await mkdtemp(join(tmpdir(),'omh-native-queue-'));
after(()=>rm(root,{recursive:true,force:true}));
const state=join(root,'.omh');
await writeFile(join(root,'review.txt'),'actual queued review source');
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const input={engine:'native',agent:'reviewer',prompt:'Review the file',approved:true};
const reply=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
const proposal={functionCall:{name:'workspace_read',args:{path:'review.txt'}}};

test('native agent runs through the durable queue using trusted host authorization and real workspace reads',async()=>{
 let turns=0,approvals=0;
 const handlers=makeHandlers(root,{stateDir:state,nativeAgentHost:{env,
  authorize:async request=>{approvals++;assert.deepEqual(request,{agent:'reviewer',name:'workspace_read',args:{path:'review.txt'}});return true;},
  fetchImpl:async(url,options)=>{
   const body=JSON.parse(options.body);
   if(++turns===1)return reply([proposal]);
   assert.equal(body.contents.at(-1).parts[0].functionResponse.response.content,'actual queued review source');
   return reply([{text:'Reviewed'}]);
  }}});
 const queue=new TaskQueue(join(state,'native.json'),handlers);
 const task=await queue.enqueue('agent.run',input);
 const done=await queue.runById(task.id);
 assert.equal(done.status,'completed',done.error);
 assert.equal(done.result.engine,'native');
 assert.equal(done.result.toolCalls,1);
 assert.equal(turns,2);assert.equal(approvals,1);
 assert.equal(Object.hasOwn(done.input,'approved'),false);
 assert.deepEqual(done.result.events,[{type:'text',part:'text'}]);
});
test('native queue selection fails closed without trusted authorization and never falls back',async()=>{
 const handlers=makeHandlers(root,{stateDir:state});
 const queue=new TaskQueue(join(state,'denied.json'),handlers);
 const task=await queue.enqueue('agent.run',{...input,authorize:true,nativeAgentHost:{authorize:true}});
 const result=await queue.runById(task.id);
 assert.equal(result.status,'failed');
 assert.match(result.error,/host authorization unavailable/);
});
test('queue approval alone does not authorize tools or unsupported roles, models and routing',async()=>{
 let requests=0;
 const handlers=makeHandlers(root,{stateDir:state,nativeAgentHost:{env,
  authorize:async()=>false,fetchImpl:async()=>{requests++;return reply([proposal]);}}});
 const queue=new TaskQueue(join(state,'restricted.json'),handlers);
 for(const [overrides,pattern] of [
  [{approved:false},/approval-required/],
  [{agent:'implementer'},/Unsupported native read-only role/],
  [{model:'google/other-model'},/model or routing unsupported/],
  [{routing:{}},/model or routing unsupported/],
  [{memoryScope:'private'},/only project memory/],
  [{engine:'unknown'},/Unknown agent engine/],
  [{},/approval-required/]
 ]){
  const task=await queue.enqueue('agent.run',{...input,...overrides});
  const result=await queue.runById(task.id);
  assert.equal(result.status,'failed');
  assert.match(result.error,pattern);
 }
 assert.equal(requests,1);
});

test('production queue rejects explicit and implicit retired engines instead of spawning or silently rerouting',async()=>{
 let requests=0;
 const handlers=makeHandlers(root,{stateDir:state,nativeAgentHost:{env,
  authorize:async()=>{throw Error('unexpected approval');},
  fetchImpl:async()=>{requests++;return reply([{text:'unexpected'}]);}}});
 const queue=new TaskQueue(join(state,'retired-engine.json'),handlers);
 for(const engine of [undefined,'opencode']){
  const task=await queue.enqueue('agent.run',{...input,engine});
  const result=await queue.runById(task.id);
  assert.equal(result.status,'failed');
  assert.match(result.error,/Legacy agent engine retired/);
  assert.equal(Object.hasOwn(result.input,'approved'),false);
 }
 assert.equal(requests,0);
});

test('hostless runtime also rejects both retired engine forms without invoking any subprocess',async()=>{
 const queue=new TaskQueue(join(state,'hostless-retired.json'),makeHandlers(root,{stateDir:state}));
 for(const engine of [undefined,'opencode']){
  const task=await queue.enqueue('agent.run',{...input,engine});
  const done=await queue.runById(task.id);
  assert.equal(done.status,'failed');
  assert.match(done.error,/Legacy agent engine retired/);
  assert.equal(Object.hasOwn(done.input,'approved'),false);
 }
});


test('native provider failures cannot complete a durable task or expose credentials',async()=>{
 const marker='private-provider-error-marker';
 const admin='private-dashboard-admin-marker';
 const scopedEnv={...env,OMH_DASHBOARD_ADMIN_TOKEN:admin};
 for(const [name,respond,pattern] of [
  ['http',()=>new Response(marker,{status:503}),/Gemini request failed \(HTTP 503\)/],
  ['incomplete',()=>Response.json({candidates:[{finishReason:'MAX_TOKENS'}]}),/did not complete/],
  ['oversize',()=>new Response('x'.repeat(1048577)),/response exceeds limit/],
  ['transport',()=>{throw Error(marker);},/Gemini transport failed/]
 ]){
  let calls=0,approvals=0;
  const handlers=makeHandlers(root,{stateDir:state,nativeAgentHost:{env:scopedEnv,
   authorize:async()=>{approvals++;return true;},
   fetchImpl:async(url,options)=>{
    calls++;
    assert.equal(options.headers['x-goog-api-key'],scopedEnv.GEMINI_API_KEY);
    assert.equal(options.redirect,'error');
    assert.ok(!JSON.stringify(options.headers).includes(admin));
    assert.ok(!options.body.includes(admin));
    return respond();
   }}});
  const queue=new TaskQueue(join(state,'provider-failure-'+name+'.json'),handlers);
  const task=await queue.enqueue('agent.run',input);
  const done=await queue.runById(task.id);
  assert.equal(done.status,'failed');
  assert.match(done.error,pattern);
  assert.equal(calls,1);assert.equal(approvals,0);
  const persisted=JSON.stringify(done);
  for(const secret of [marker,admin,scopedEnv.GEMINI_API_KEY])assert.ok(!persisted.includes(secret));
 }
});
