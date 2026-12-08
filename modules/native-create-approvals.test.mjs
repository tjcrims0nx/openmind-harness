import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {NativeReadApprovals,NativeCreateApprovals} from './native-read-approvals.mjs';
import {NativeCreateEffects} from './native-create-effects.mjs';
import {runNativeImplementer} from './native-implementer.mjs';

async function fixture(t){
 const workspace=await mkdtemp(join(tmpdir(),'omh-create-approval-'));
 t.after(()=>rm(workspace,{recursive:true,force:true}));
 const stateDir=join(workspace,'.omh');
 const options={pollMs:20,ttlMs:15000};
 return {workspace,stateDir,worker:new NativeCreateApprovals(stateDir,options),
  operator:new NativeCreateApprovals(stateDir,options),reader:new NativeReadApprovals(stateDir,options)};
}
async function pending(store){
 for(let i=0;i<250;i++){
  const [record]=await store.list();
  if(record)return record;
  await delay(20);
 }
 throw Error('Create approval did not become pending');
}
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const proposal=(path,content)=>({agent:'implementer',name:'workspace_create',args:{path,content}});
const response=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});

test('native create approval binds exact text and path in a separate one-time approval domain',async t=>{
 const f=await fixture(t);
 const text='line one\nline two\n';
 const running=f.worker.authorize(proposal('new.txt',text));
 const record=await pending(f.operator);
 assert.equal(record.content,text);
 assert.equal(record.path,'new.txt');
 assert.deepEqual(await f.reader.list(),[]);
 assert.equal(await f.reader.decide({...record,decision:'allow'}),false);
 assert.equal(await f.operator.decide({...record,binding:'0'.repeat(64),decision:'allow'}),false);
 assert.equal(await f.operator.decide({...record,decision:'allow'}),true);
 assert.equal(await running,true);
 assert.deepEqual(await f.operator.list(),[]);
 assert.equal(await f.operator.decide({...record,decision:'allow'}),false);
 const next=f.worker.authorize(proposal('new.txt','changed content'));
 const second=await pending(f.operator);
 assert.notEqual(second.binding,record.binding);
 assert.equal(await f.operator.decide({id:second.id,binding:record.binding,decision:'allow'}),false);
 assert.equal(await f.operator.decide({...second,decision:'deny'}),true);
 assert.equal(await next,false);
 assert.ok(!(await readFile(join(f.stateDir,'native-create-approvals.json'),'utf8')).includes('changed content'));
});
test('only exact portable text file create proposals enter the separate store',async t=>{
 const f=await fixture(t);
 for(const request of [
  {...proposal('new.txt','ok'),agent:'reviewer'},
  {...proposal('new.txt','ok'),name:'workspace_read'},
  proposal('../outside.txt','ok'),proposal('new.txt','x'.repeat(32001)),
  proposal('new.txt','\ud800'),
  {...proposal('new.txt','ok'),args:{path:'new.txt',content:'ok',approved:true}},
 ]){
  assert.equal(await f.worker.authorize(request),false);
 }
 assert.deepEqual(await f.operator.list(),[]);
});
test('real native creation waits for exact approval and retains its effect evidence',async t=>{
 const f=await fixture(t);
 let turns=0;
 const text='approved new content\n';
 const running=runNativeImplementer({prompt:'Create a new file',workspace:f.workspace,stateDir:f.stateDir,approved:true},
  {env,authorize:(request,options)=>f.worker.authorize(request,options),
   fetchImpl:async()=>++turns===1?response([{functionCall:{name:'workspace_create',args:{path:'new.txt',content:text}}}]):response([{text:'File created'}])});
 const record=await pending(f.operator);
 assert.equal(record.content,text);
 await assert.rejects(readFile(join(f.workspace,'new.txt')),{code:'ENOENT'});
 assert.deepEqual(await new NativeCreateEffects(f.stateDir).list(),[]);
 assert.equal(await f.operator.decide({...record,decision:'allow'}),true);
 const done=await running;
 assert.deepEqual(done.created,['new.txt']);
 assert.equal(await readFile(join(f.workspace,'new.txt'),'utf8'),text);
 const [effect]=await new NativeCreateEffects(f.stateDir).list();
 assert.equal(effect.id,done.effectIds[0]);
 assert.equal(effect.status,'created');
 assert.ok(!JSON.stringify(effect).includes(text));
});
test('denial and cancellation leave no file and no reusable create grant',async t=>{
 const f=await fixture(t);
 for(const cancel of [false,true]){
  const controller=new AbortController();
  const running=runNativeImplementer({prompt:'Create a new file',workspace:f.workspace,stateDir:f.stateDir,approved:true},
   {env,signal:controller.signal,authorize:(request,options)=>f.worker.authorize(request,options),
    fetchImpl:async()=>response([{functionCall:{name:'workspace_create',args:{path:'denied.txt',content:'not authorized'}}}])});
  const rejected=assert.rejects(running);
  const record=await pending(f.operator);
  if(cancel)controller.abort();
  else assert.equal(await f.operator.decide({...record,decision:'deny'}),true);
  await rejected;
  assert.equal(await f.operator.decide({...record,decision:'allow'}),false);
  await assert.rejects(readFile(join(f.workspace,'denied.txt')),{code:'ENOENT'});
 }
 assert.deepEqual(await new NativeCreateEffects(f.stateDir).list(),[]);
});
