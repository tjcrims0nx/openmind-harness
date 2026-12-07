import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {NativeReadApprovals} from './native-read-approvals.mjs';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';

async function fixture(t,options={}){
 const dir=await mkdtemp(join(tmpdir(),'omh-native-approvals-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return {dir,worker:new NativeReadApprovals(dir,{pollMs:20,ttlMs:10000,...options}),operator:new NativeReadApprovals(dir)};
}
const request={agent:'reviewer',name:'workspace_read',args:{path:'src/main.js'}};
async function pending(store){
 for(let i=0;i<200;i++){
  const [record]=await store.list();
  if(record)return record;
  await delay(20);
 }
 throw Error('Approval did not become pending');
}
test('independent local stores bind an approval to one exact read and consume it once',async t=>{
 const {worker,operator}=await fixture(t);
 const running=worker.authorize(request);
 const record=await pending(operator);
 assert.equal(record.path,'src/main.js');
 assert.equal(record.agent,'reviewer');
 assert.equal(await operator.decide({id:record.id,binding:'0'.repeat(64),decision:'allow'}),false);
 assert.equal(await operator.decide({...record,decision:'allow'}),true);
 assert.equal(await running,true);
 assert.equal(await operator.decide({...record,decision:'allow'}),false);
 assert.deepEqual(await operator.list(),[]);
 const next=worker.authorize(request);
 const second=await pending(operator);
 assert.notEqual(second.id,record.id);
 assert.equal(await operator.decide({...record,decision:'allow'}),false);
 assert.equal(await operator.decide({...second,decision:'deny'}),true);
 assert.equal(await next,false);
});
test('cancelled and expired native approvals cannot be reused',async t=>{
 const {worker,operator}=await fixture(t,{ttlMs:1000});
 const controller=new AbortController();
 const cancelled=worker.authorize(request,{signal:controller.signal});
 const assertion=assert.rejects(cancelled,{name:'AbortError'});
 const record=await pending(operator);
 controller.abort();
 await assertion;
 assert.equal(await operator.decide({...record,decision:'allow'}),false);
 const expiring=worker.authorize(request);
 const expired=await pending(operator);
 assert.equal(await expiring,false);
 assert.equal(await operator.decide({...expired,decision:'allow'}),false);
 assert.deepEqual(await operator.list(),[]);
});
test('only scoped portable read proposals can enter approval store',async t=>{
 const {worker,operator}=await fixture(t);
 for(const path of ['../outside','C:/outside','/absolute','x:stream','CON.txt','file.','src\\file']){
  assert.equal(await worker.authorize({...request,args:{path}}),false,path);
 }
 assert.equal(await worker.authorize({...request,name:'workspace_write'}),false);
 assert.equal(await worker.authorize({...request,args:{path:'src/main.js',approved:true}}),false);
 assert.deepEqual(await operator.list(),[]);
});
test('dashboard approval decisions require admin token, origin, CSRF and exact binding',async t=>{
 const {dir,worker,operator}=await fixture(t);
 const adminToken='native-approval-test-token-'.padEnd(64,'x');
 const server=await createDashboardServer(dir,{adminToken,workspace:dir});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const {csrf}=await (await fetch(base+'/api/session')).json();
 const headers={'Content-Type':'application/json','Origin':base,'X-OMH-CSRF':csrf,'X-OMH-Admin-Token':adminToken};
 const post=(route,body,overrides={})=>fetch(base+'/api/native/approvals/'+route,{method:'POST',headers:{...headers,...overrides},body:JSON.stringify(body)});
 const running=worker.authorize(request);
 const record=await pending(operator);
 assert.equal((await post('list',{}, {'X-OMH-Admin-Token':'bad'})).status,403);
 assert.equal((await post('list',{}, {'X-OMH-CSRF':'bad'})).status,403);
 assert.equal((await post('list',{}, {'Origin':'http://example.invalid'})).status,403);
 const listed=await post('list',{});
 assert.equal(listed.status,200);
 assert.deepEqual((await listed.json()).requests,[record]);
 const decision={id:record.id,binding:record.binding,decision:'allow'};
 assert.equal((await post('decide',{...decision,extra:true})).status,400);
 assert.equal((await post('decide',{...decision,binding:'0'.repeat(64)})).status,409);
 assert.equal((await post('decide',decision,{'X-OMH-Admin-Token':'bad'})).status,403);
 assert.equal((await post('decide',decision)).status,200);
 assert.equal(await running,true);
 assert.equal((await post('decide',decision)).status,409);
});
