import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runNativeDelegation} from './native-delegation.mjs';
const workspace=await mkdtemp(join(tmpdir(),'omh-delegation-'));
after(()=>rm(workspace,{recursive:true,force:true}));
await writeFile(join(workspace,'source.txt'),'real source marker');
const input={prompt:'Coordinate a review',workspace,approved:true};
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const reply=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
const proposal=(name='delegate_readonly',args={agent:'reviewer',prompt:'Read source.txt'})=>({functionCall:{name,args,id:'call-id'}});
test('delegation executes real child read with independent approval and returns result',async()=>{
 let turn=0,delegations=0,reads=0;
 const out=await runNativeDelegation(input,{env,authorizeDelegation:async request=>{
  delegations++;assert.deepEqual(request,{agent:'reviewer',prompt:'Read source.txt'});return true;
 },authorizeChildRead:async request=>{
  reads++;assert.deepEqual(request,{agent:'reviewer',name:'workspace_read',args:{path:'source.txt'}});return true;
 },fetchImpl:async(url,options)=>{
  const body=JSON.parse(options.body);
  if(++turn===1)return reply([proposal()]);
  if(turn===2){
   assert.deepEqual(body.tools[0].functionDeclarations.map(t=>t.name),['workspace_read']);
   assert.ok(!options.body.includes(input.prompt));
   return reply([proposal('workspace_read',{path:'source.txt'})]);
  }
  if(turn===3){
   assert.equal(body.contents.at(-1).parts[0].functionResponse.response.content,'real source marker');
   return reply([{text:'Reviewed source marker'}]);
  }
  assert.equal(body.tools,undefined);
  assert.deepEqual(body.contents.at(-1).parts[0].functionResponse.response,{agent:'reviewer',text:'Reviewed source marker'});
  return reply([{text:'Review completed'}]);
 }});
 assert.equal(turn,4);assert.equal(delegations,1);assert.equal(reads,1);
 assert.equal(out.delegations,1);assert.equal(out.childToolCalls,1);assert.equal(out.text,'Review completed');
});
test('unauthorized delegation and privilege injection fail closed',async()=>{
 let calls=0,approvals=0;
 const options={env,authorizeDelegation:async()=>{approvals++;return false;},authorizeChildRead:async()=>{throw Error('Unexpected child read');},
 fetchImpl:async()=>{calls++;return reply([proposal()]);}};
 await assert.rejects(runNativeDelegation({...input,approved:false},options),/host authorization/);
 assert.equal(calls,0);
 await assert.rejects(runNativeDelegation(input,options),/approval-required/);
 assert.equal(calls,1);assert.equal(approvals,1);
 for(const bad of [proposal('delegate_readonly',{agent:'implementer',prompt:'edit'}),proposal('delegate_readonly',{agent:'reviewer',prompt:'read',approved:true}),proposal('delegate_readonly',{agent:'reviewer',prompt:'read',workspace:'/other'})]){
  await assert.rejects(runNativeDelegation(input,{...options,fetchImpl:async()=>reply([bad])}),/proposal denied/);
 }
 await assert.rejects(runNativeDelegation(input,{...options,fetchImpl:async()=>reply([proposal(),proposal()])}),/budget exceeded/);
 assert.equal(approvals,1);
});
test('child cannot delegate or inherit parent approval for reads',async()=>{
 for(const call of [proposal(),proposal('workspace_read',{path:'source.txt'})]){
  let turns=0,reads=0;
  await assert.rejects(runNativeDelegation(input,{env,authorizeDelegation:async()=>true,authorizeChildRead:async()=>{reads++;return false;},
   fetchImpl:async()=>reply([++turns===1?proposal():call])}),/proposal denied|approval-required/);
  assert.equal(turns,2);assert.equal(reads,call.functionCall.name==='workspace_read'?1:0);
 }
});
test('cancellation at delegation approval prevents child provider request',async()=>{
 const controller=new AbortController();let turns=0;
 await assert.rejects(runNativeDelegation(input,{env,signal:controller.signal,
  authorizeDelegation:async()=>{controller.abort(new Error('cancelled'));return true;},
  authorizeChildRead:async()=>true,fetchImpl:async()=>{turns++;return reply([proposal()]);}}),/cancelled/);
 assert.equal(turns,1);
});
