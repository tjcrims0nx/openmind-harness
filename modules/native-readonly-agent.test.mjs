import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryStore} from './memory.mjs';
import {runNativeReadOnlyAgent,NATIVE_READ_ONLY_ROLES} from './native-readonly-agent.mjs';
const root=await mkdtemp(join(tmpdir(),'omh-native-role-'));
after(()=>rm(root,{recursive:true,force:true}));
const stateDir=join(root,'.omh');
await mkdir(stateDir);
await writeFile(join(root,'source.txt'),'actual source marker');
await writeFile(join(root,'.env'),'secret file marker');
const memory=new MemoryStore(join(stateDir,'memory.json'));
await memory.add({scope:'project',title:'Project',content:'project note marker',approved:true});
await memory.add({scope:'private',title:'Private',content:'private note marker',approved:true});
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const input={agent:'reviewer',prompt:'Review source',workspace:root,stateDir,approved:true};
const reply=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
const proposal=(name='workspace_read',args={path:'source.txt'})=>({functionCall:{name,args}});
test('read-only roles receive real approved file data and explicitly enabled project notes only',async()=>{
 assert.deepEqual(NATIVE_READ_ONLY_ROLES,['planner','reviewer','tester']);
 for(const agent of NATIVE_READ_ONLY_ROLES){
  let requests=0,approvals=0;
  const out=await runNativeReadOnlyAgent({...input,agent,useMemory:true},{env,authorize:async call=>{
   approvals++;assert.deepEqual(call,{agent,name:'workspace_read',args:{path:'source.txt'}});return true;
  },fetchImpl:async(url,options)=>{
   const body=JSON.parse(options.body);
   assert.ok(options.body.includes('project note marker'));
   assert.ok(!options.body.includes('private note marker'));
   assert.deepEqual(body.tools[0].functionDeclarations.map(t=>t.name),['workspace_read']);
   if(++requests===1)return reply([proposal()]);
   assert.equal(body.contents.at(-1).parts[0].functionResponse.response.content,'actual source marker');
   return reply([{text:'Reviewed'}]);
  }});
  assert.equal(out.agent,agent);assert.equal(out.toolCalls,1);assert.equal(approvals,1);assert.equal(requests,2);
 }
});
test('private memory and unsupported roles cannot reach the provider',async()=>{
 let requests=0;
 const options={env,authorize:async()=>true,fetchImpl:async()=>{requests++;return reply([{text:'ok'}]);}};
 await assert.rejects(runNativeReadOnlyAgent({...input,memoryScope:'private',useMemory:true},options),/only project memory/);
 await assert.rejects(runNativeReadOnlyAgent({...input,agent:'implementer'},options),/Unsupported native/);
 await assert.rejects(runNativeReadOnlyAgent({...input,approved:false},options),/host approval/);
 assert.equal(requests,0);
 const result=await runNativeReadOnlyAgent(input,{...options,fetchImpl:async(url,options)=>{
  assert.ok(!options.body.includes('project note marker'));return reply([{text:'ok'}]);
 }});
 assert.equal(result.toolCalls,0);
});
test('write execution and sensitive reads denied; existing workspace policy still enforced',async()=>{
 let approvals=0;
 const options={env,authorize:async()=>{approvals++;return true;}};
 for(const bad of [proposal('workspace_write',{path:'source.txt',content:'changed'}),proposal('sandbox_exec',{command:'echo'}),proposal('workspace_read',{path:'source.txt',approved:true})]){
  await assert.rejects(runNativeReadOnlyAgent(input,{...options,fetchImpl:async()=>reply([proposal(),bad])}),/proposal denied/);
 }
 assert.equal(approvals,0);
 for(const path of ['.env','.omh/memory.json','../outside.txt']){
  await assert.rejects(runNativeReadOnlyAgent(input,{...options,fetchImpl:async()=>reply([proposal('workspace_read',{path})])}),/Sensitive path denied|Path escapes workspace/);
 }
 assert.equal(await readFile(join(root,'source.txt'),'utf8'),'actual source marker');
 await assert.rejects(runNativeReadOnlyAgent(input,{...options,authorize:async()=>false,fetchImpl:async()=>reply([proposal()])}),/approval-required/);
});
test('cancellation after authorization prevents read and continuation',async()=>{
 const controller=new AbortController();let requests=0;
 await assert.rejects(runNativeReadOnlyAgent(input,{env,signal:controller.signal,
  authorize:async()=>{controller.abort(new Error('cancelled'));return true;},
  fetchImpl:async()=>{requests++;return reply([proposal()]);}}),/cancelled/);
 assert.equal(requests,1);
});
