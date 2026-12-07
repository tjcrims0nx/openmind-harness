import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {TaskQueue} from './task-queue.mjs';
import {makeHandlers} from './queue-handlers.mjs';
import {NativeReadApprovals,NativeCreateApprovals} from './native-read-approvals.mjs';
import {NativeCreateEffects} from './native-create-effects.mjs';

const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const input={engine:'native',agent:'implementer',prompt:'Create a new note',approved:true};
const reply=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
const create={functionCall:{name:'workspace_create',args:{path:'new.txt',content:'authorized content'}}};
async function fixture(t,fetchImpl){
 const workspace=await mkdtemp(join(tmpdir(),'omh-native-write-queue-'));
 t.after(()=>rm(workspace,{recursive:true,force:true}));
 const stateDir=join(workspace,'.omh'),file=join(stateDir,'tasks.json');
 const reader=new NativeReadApprovals(stateDir,{pollMs:20,ttlMs:15000});
 const writer=new NativeCreateApprovals(stateDir,{pollMs:20,ttlMs:15000});
 const handlers=makeHandlers(workspace,{stateDir,nativeAgentHost:{env,fetchImpl,
  authorize:(request,options)=>reader.authorize(request,options),
  authorizeCreate:(request,options)=>writer.authorize(request,options)}});
 const queue=await new TaskQueue(file,handlers).load();
 const journal=new NativeCreateEffects(stateDir);
 return {workspace,stateDir,file,reader,writer,handlers,queue,journal};
}
async function pending(store){
 for(let i=0;i<250;i++){
  const [record]=await store.list();
  if(record)return record;
  await delay(20);
 }
 throw Error('Approval did not become pending');
}

test('queued native implementer requires independent read and exact create approvals and persists effect references',async t=>{
 let turns=0;
 const f=await fixture(t,async(url,options)=>{
  const body=JSON.parse(options.body);
  if(++turns===1)return reply([{functionCall:{name:'workspace_read',args:{path:'source.txt'}}}]);
  if(turns===2){
   assert.equal(body.contents.at(-1).parts[0].functionResponse.response.content,'source');
   return reply([create]);
  }
  const [effect]=await f.journal.list();
  const record=(await new TaskQueue(f.file).load()).list()[0];
  assert.deepEqual(record.nativeEffectIds,[effect.id]);
  assert.equal(effect.status,'created');
  return reply([{text:'Created new.txt'}]);
 });
 await writeFile(join(f.workspace,'source.txt'),'source');
 const task=await f.queue.enqueue('agent.run',{...input,task:{id:'untrusted',attempt:99}});
 const running=f.queue.runById(task.id);
 const read=await pending(f.reader);
 assert.equal(read.agent,'implementer');
 assert.equal(read.path,'source.txt');
 assert.deepEqual(await f.writer.list(),[]);
 assert.equal(await f.reader.decide({...read,decision:'allow'}),true);
 const write=await pending(f.writer);
 assert.equal(write.content,'authorized content');
 assert.equal(await f.reader.decide({...write,decision:'allow'}),false);
 await assert.rejects(readFile(join(f.workspace,'new.txt')),{code:'ENOENT'});
 assert.equal(await f.writer.decide({...write,decision:'allow'}),true);
 const done=await running;
 assert.equal(done.status,'completed',done.error);
 assert.equal(await readFile(join(f.workspace,'new.txt'),'utf8'),'authorized content');
 const [effect]=await f.journal.list();
 assert.deepEqual(effect.task,{id:task.id,attempt:1});
 assert.deepEqual(done.nativeEffectIds,[effect.id]);
 assert.deepEqual(done.result.effectIds,[effect.id]);
 assert.equal(effect.status,'created');
});

test('failed provider response after actual create retains effect attribution and blocks same-task retry',async t=>{
 let turns=0;
 const f=await fixture(t,async()=>{if(++turns===1)return reply([create]);throw Error('provider disconnected');});
 const task=await f.queue.enqueue('agent.run',input);
 const running=f.queue.runById(task.id);
 const request=await pending(f.writer);
 assert.equal(await f.writer.decide({...request,decision:'allow'}),true);
 const done=await running;
 assert.equal(done.status,'failed');
 const [effect]=await f.journal.list();
 assert.deepEqual(effect.task,{id:task.id,attempt:1});
 assert.deepEqual(done.nativeEffectIds,[effect.id]);
 assert.equal(effect.status,'created');
 assert.equal(await readFile(join(f.workspace,'new.txt'),'utf8'),'authorized content');
 await assert.rejects(f.queue.retry(task.id),/cannot be retried/);
 assert.equal((await new TaskQueue(f.file).load()).list()[0].status,'failed');
});

test('cancelled pending write cannot create a file or reuse the approval',async t=>{
 const f=await fixture(t,async()=>reply([create]));
 const task=await f.queue.enqueue('agent.run',input);
 const running=f.queue.runById(task.id);
 const request=await pending(f.writer);
 await new TaskQueue(f.file).cancel(task.id);
 const done=await running;
 assert.equal(done.status,'cancelled');
 assert.equal(await f.writer.decide({...request,decision:'allow'}),false);
 assert.deepEqual(await f.journal.list(),[]);
 await assert.rejects(readFile(join(f.workspace,'new.txt')),{code:'ENOENT'});
});

test('direct handler invocation without durable queue attribution fails closed before provider call',async t=>{
 let calls=0;
 const f=await fixture(t,async()=>{calls++;return reply([create]);});
 await assert.rejects(f.handlers['agent.run'](input),/durable queue attribution/);
 assert.equal(calls,0);
});
