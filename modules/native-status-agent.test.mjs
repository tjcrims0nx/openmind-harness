import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskQueue} from './task-queue.mjs';
import {makeHandlers} from './queue-handlers.mjs';
const root=await mkdtemp(join(tmpdir(),'omh-native-status-'));
after(()=>rm(root,{recursive:true,force:true}));
const previous={OMH_WORKSPACE:process.env.OMH_WORKSPACE,OMH_STATE_DIR:process.env.OMH_STATE_DIR};
process.env.OMH_WORKSPACE=root;process.env.OMH_STATE_DIR=root;
const {runNativeStatusAgent}=await import('./native-status-agent.mjs');
for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const input={prompt:'Read status',approved:true};
const reply=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
const proposal=(name='omh_status',args={})=>({functionCall:{name,args,id:'status-call'}});
test('native loop reads the real runtime MCP queue status and sends only counts',async()=>{
 const queue=new TaskQueue(join(root,'tasks.json'),makeHandlers(root,{stateDir:root}));
 await queue.enqueue('workspace.read',{path:'private-marker'});
 let turns=0,approvals=0;
 const out=await runNativeStatusAgent(input,{env,authorize:async call=>{
  approvals++;assert.deepEqual(call,{name:'omh_status',args:{}});return true;
 },fetchImpl:async(url,options)=>{
  const body=JSON.parse(options.body);
  if(++turns===1){assert.deepEqual(body.tools[0].functionDeclarations.map(t=>t.name),['omh_status']);return reply([proposal()]);}
  assert.deepEqual(body.contents.at(-1).parts,[{functionResponse:{name:'omh_status',response:{queued:1,taskCount:1},id:'status-call'}}]);
  assert.ok(!options.body.includes('private-marker'));return reply([{text:'One queued task.'}]);
 }});
 assert.equal(approvals,1);assert.equal(turns,2);assert.equal(out.toolCalls,1);assert.equal(out.text,'One queued task.');
});
test('host approval and per-call approval cannot be supplied by model arguments',async()=>{
 let approvals=0,requests=0;
 const authorize=async()=>{approvals++;return false;};
 const fetchImpl=async()=>{requests++;return reply([proposal()]);};
 await assert.rejects(runNativeStatusAgent({prompt:'status'},{env,authorize,fetchImpl}),/host approval/);
 assert.equal(requests,0);
 await assert.rejects(runNativeStatusAgent(input,{env,authorize,fetchImpl}),/approval-required/);
 assert.equal(approvals,1);assert.equal(requests,1);
 for(const invalid of [proposal('omjb_status'),proposal('omh_status',{approved:true}),proposal('omh_queue_read',{path:'x'})]){
  await assert.rejects(runNativeStatusAgent(input,{env,authorize,fetchImpl:async()=>reply([proposal(),invalid])}),/proposal denied/);
 }
 assert.equal(approvals,1);
});
test('cancellation after authorization prevents tool dispatch; budget is bounded',async()=>{
 const controller=new AbortController();let requests=0;
 await assert.rejects(runNativeStatusAgent(input,{env,signal:controller.signal,
  authorize:async()=>{controller.abort(new Error('cancelled before dispatch'));return true;},
  fetchImpl:async()=>{requests++;return reply([proposal()]);}}),/cancelled before dispatch/);
 assert.equal(requests,1);
 let approvals=0;
 await assert.rejects(runNativeStatusAgent(input,{env,authorize:async()=>{approvals++;return true;},
  fetchImpl:async()=>reply([proposal(),proposal(),proposal(),proposal()])}),/tool budget exceeded/);
 assert.equal(approvals,0);
});
