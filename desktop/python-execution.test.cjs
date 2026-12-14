'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPythonExecution}=require('./python-execution.cjs');
const workspace={sender:{}};
const request={source:'print(21 * 2)'};

function harness(overrides={}){
 const trail=[];
 let launches=0, now=0;
 const broker=createPythonExecution({
  authorize:context=>context===workspace,
  audit:{append:value=>trail.push(value)},
  approve:()=>true, platform:'linux', now:()=>now,
  execute:async()=>{launches++;return {stdout:'42\n',stderr:''};}, ...overrides
 });
 return {broker,trail,count:()=>launches,time:value=>{now=value;}};
}
test('invalid and foreign requests cannot open consent or launch Python',async()=>{
 const h=harness({approve:()=>assert.fail('unexpected consent')});
 assert.equal((await h.broker.run({sender:{}},request)).status,'denied');
 for (const invalid of [undefined,'code',{}, {source:' '}, {source:'é'.repeat(4097)}, {source:'a\0b'}, {...request,args:[]}]) {
  assert.equal((await h.broker.run(workspace,invalid)).status,'invalid');
 }
 assert.equal(h.count(),0);
 assert.deepEqual(h.trail,[]);
});
test('one immutable request, separate consent for each execution, metadata-only audit',async()=>{
 let denied=true;
 const h=harness({approve:info=>{
  assert.deepEqual(Object.keys(info).sort(),['bytes','digest']);
  assert.match(info.digest,/^[0-9a-f]{64}$/);
  return !denied;
 }});
 assert.equal((await h.broker.run(workspace,request)).status,'cancelled');
 assert.equal(h.count(),0);
 denied=false;
 assert.deepEqual(await h.broker.run(workspace,request),{status:'ok',stdout:'42\n',stderr:''});
 assert.equal(h.count(),1);
 assert.deepEqual(h.trail.map(x=>x.event),['denied','approved','started','completed']);
 assert.ok(h.trail.every(item=>Object.keys(item).sort().join(',')==='event,platform,runId'));
 assert.equal(h.trail[1].runId,h.trail[3].runId);
 assert.notEqual(h.trail[0].runId,h.trail[1].runId);
});
test('no parallel consent or launch, and navigation revokes an in-flight approval',async()=>{
 let release;
 const h=harness({approve:()=>new Promise(resolve=>{release=resolve;})});
 const pending=h.broker.run(workspace,request);
 assert.equal((await h.broker.run(workspace,request)).status,'busy');
 assert.equal(h.broker.cancel({sender:{}}),false);
 h.broker.invalidate();
 release(true);
 assert.equal((await pending).status,'cancelled');
 assert.equal(h.count(),0);
});
test('rolling aggregate budget counts successful launches, then expires',async()=>{
 const h=harness();
 for (let i=0;i<4;i++) assert.equal((await h.broker.run(workspace,request)).status,'ok');
 h.time(59_999);
 assert.equal((await h.broker.run(workspace,request)).status,'rate-limited');
 h.time(60_000);
 assert.equal((await h.broker.run(workspace,request)).status,'ok');
 assert.equal(h.count(),5);
});
test('audit failure blocks execution, and terminal audit failure withholds output',async()=>{
 const h=harness({audit:{append(){throw Error('private path');}}});
 assert.deepEqual(await h.broker.run(workspace,request),{status:'unavailable'});
 assert.equal(h.count(),0);
 const second=harness({audit:{append({event}){if(event==='completed')throw Error('private path');}}});
 assert.deepEqual(await second.broker.run(workspace,request),{status:'unavailable'});
 assert.equal(second.count(),1);
});
test('stop is tied to the workspace and never delivers a canceled job result',async()=>{
 const h=harness({execute:(_, {signal})=>new Promise(resolve=>{
  signal.addEventListener('abort',()=>resolve({stdout:'never deliver',stderr:''}),{once:true});
 })});
 const run=h.broker.run(workspace,request);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.broker.cancel({sender:{}}),false);
 assert.equal(h.broker.cancel(workspace),true);
 assert.deepEqual(await run,{status:'cancelled'});
 assert.equal(h.trail.at(-1).event,'cancelled');
});
test('total returned output is constrained across stdout and stderr',async()=>{
 const h=harness({execute:async()=>({stdout:'x'.repeat(200000),stderr:'x'.repeat(70000)})});
 assert.deepEqual(await h.broker.run(workspace,request),{status:'resource-limit'});
 assert.equal(h.trail.at(-1).event,'resource-limit');
});
