import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskQueue} from './task-queue.mjs';
import {TraceJournal} from './trace-journal.mjs';
import {analyzeCsv} from './data-analysis.mjs';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';

async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'omh-governed-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return dir;
}
test('one operator grant binds the exact sandbox input, survives reopening, and expires at claim',async t=>{
 const file=join(await fixture(t),'tasks.json');
 let calls=0;
 const handlers={'sandbox.exec':async (_,ctx)=>{assert.equal(ctx.executionApproved,true);calls++;throw Error('fixture failure');}};
 const queue=new TaskQueue(file,handlers);
 const submitted=await queue.enqueue('sandbox.exec',{command:'cmd',args:['/c','echo ok'],approved:true,executionGrant:true});
 assert.equal(await queue.runNext(),null);
 const review=await queue.reviewExecution(submitted.id);
 assert.equal(review.attempt,1);
 const changed=JSON.parse(await readFile(file,'utf8'));
 changed.tasks[0].input.args[1]='echo different';
 await writeFile(file,JSON.stringify(changed));
 await assert.rejects(queue.approveExecution(submitted.id,review.binding),/does not match/);
 const updated=await queue.reviewExecution(submitted.id);
 const other=new TaskQueue(file,{'sandbox.exec':Object.assign(async()=>assert.fail(),{executionScope:join(tmpdir(),'other-workspace')})});
 await assert.rejects(other.approveExecution(submitted.id,updated.binding),/does not match/);
 await queue.approveExecution(submitted.id,updated.binding);
 assert.equal(await other.runNext(),null,'a daemon pointed at another workspace cannot spend the grant');
 const replacement=new TaskQueue(file,handlers);
 assert.equal((await replacement.runNext()).status,'failed');
 await replacement.retry(submitted.id);
 await assert.rejects(replacement.approveExecution(submitted.id,updated.binding),/does not match/);
 assert.equal(await replacement.runNext(),null);
 assert.equal(calls,1);
});
test('legacy saved sandbox approvals remain queued until explicitly granted',async t=>{
 const file=join(await fixture(t),'tasks.json');
 await writeFile(file,JSON.stringify({version:2,tasks:[{id:'old',kind:'sandbox.exec',status:'queued',attempts:0,input:{approved:true}}]}));
 assert.equal(await new TaskQueue(file,{'sandbox.exec':()=>assert.fail()}).runNext(),null);
});
test('concurrent execution records verify, and tail deletion blocks further execution audit writes',async t=>{
 const file=join(await fixture(t),'execution.jsonl');
 const create=()=>new TraceJournal(file,{enabled:true,checkpointed:true});
 await Promise.all([1,2,3].map(id=>create().record('sandbox.started',{id})));
 const receipt=await create().checkpoint();
 assert.equal(receipt.seq,3);
 const entries=(await readFile(file,'utf8')).trimEnd().split('\n');
 await writeFile(file,entries.slice(0,2).join('\n')+'\n');
 await assert.rejects(create().checkpoint(),/checkpoint mismatch/);
 await assert.rejects(create().record('sandbox.started',{}),/checkpoint mismatch/);
 const tail=JSON.parse(entries[1]);
 await writeFile(file+'.head',JSON.stringify({seq:tail.seq,hash:tail.hash}));
 await assert.rejects(create().checkpoint(receipt),/receipt mismatch/);
 const first=JSON.parse(entries[0]);first.fields.id=99;
 await writeFile(file,JSON.stringify(first)+'\n'+entries[1]+'\n');
 await assert.rejects(create().record('sandbox.started',{}),/integrity/);
});
test('CSV handles quoted rows, missing data, extreme finite values, and formula-like text',()=>{
 const r=analyzeCsv('\uFEFF"location, label",revenue,weight,note\r\n"east\nside",1.79e308,,=1+1\r\n"west ""branch""",1.79e308,3,\r\n');
 assert.equal(r.rows,2);
 assert.deepEqual(r.columns[1],{name:'revenue',present:2,missing:0,type:'number',min:1.79e308,max:1.79e308,mean:1.79e308});
 assert.equal(r.columns[2].missing,1);
 assert.equal(r.columns[3].type,'text');
 for(const invalid of ['a,a\n1,2','a,b\n1','a\n"open','x\n'+'2\n'.repeat(2001),'x'.repeat(65537)])assert.throws(()=>analyzeCsv(invalid));
});
test('CSV means survive cancellation, overflow and subnormal rounding',()=>{
 const mean=values=>analyzeCsv(['value',...values].join('\n')).columns[0].mean;
 for(const large of [1e16,1e308]){
  for(const values of [[large,1,-large],[large,-large,1],[-large,1,large]]){
   assert.equal(mean(values),1/3);
   assert.equal(mean(values.map(value=>-value)),-1/3);
  }
 }
 const max=Number.MAX_VALUE,min=Number.MIN_VALUE;
 assert.equal(mean([max,max,-max,-max,5*min]),min);
 assert.equal(mean([max,max]),max);
 assert.equal(mean([0,min]),0);
 assert.equal(mean([min,2*min]),2*min);
});
test('local analysis requires session and origin, records only dimensions, and refuses a damaged audit',async t=>{
 const dir=await fixture(t);
 const server=await createDashboardServer(dir);
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 t.after(()=>new Promise(ok=>server.close(ok)));
 const url='http://127.0.0.1:'+server.address().port;
 const {csrf}=await(await fetch(url+'/api/session')).json();
 const payload={csv:'sensitive-label,value\nprivate,17'};
 const post=(extra={},body=payload)=>fetch(url+'/api/analysis',{method:'POST',headers:{origin:url,'content-type':'application/json','x-omh-csrf':csrf,...extra},body:JSON.stringify(body)});
 assert.equal((await post({origin:'https://example.org'})).status,403);
 assert.equal((await post({'x-omh-csrf':''})).status,403);
 assert.equal((await post({}, {...payload,path:'unaccepted'})).status,400);
 const response=await post();assert.equal(response.status,200);
 assert.equal((await response.json()).columns[1].mean,17);
 const file=join(dir,'execution.jsonl');
 assert.doesNotMatch(await readFile(file,'utf8'),/private|sensitive-label/);
 await writeFile(file,'');
 assert.equal((await post()).status,503);
});
