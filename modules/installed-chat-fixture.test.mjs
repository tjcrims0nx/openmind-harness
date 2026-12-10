import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import fixtureModule from '../scripts/installed-chat-fixture.cjs';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';

test('controlled installed-chat upstream exercises the real dashboard stream and observes client cancellation', {timeout:20000}, async t=>{
 const {startFixture,model,answerPrompt,cancelPrompt}=fixtureModule;
 const marker='fixture-key-not-for-local-provider';
 const fixture=await startFixture(marker,0);
 t.after(()=>fixture.close());
 const state=await mkdtemp(join(tmpdir(),'omh-installed-chat-test-'));
 const dashboard=await createDashboardServer(state,{
  chatEnv:{GEMINI_API_KEY:marker,OMH_OLLAMA_MODEL:model},
  chatEndpoints:{ollama:'http://127.0.0.1:'+fixture.port+'/v1/chat/completions'},
 });
 t.after(async()=>{const closed=once(dashboard,'close');dashboard.close();dashboard.closeAllConnections();await closed;await rm(state,{recursive:true,force:true});});
 dashboard.listen(0,'127.0.0.1');
 await once(dashboard,'listening');
 const base='http://127.0.0.1:'+dashboard.address().port;
 const {csrf}=await (await fetch(base+'/api/session')).json();
 const post=(content,signal)=>fetch(base+'/api/chat',{
  method:'POST',signal,headers:{Origin:base,'X-OMH-CSRF':csrf,'Content-Type':'application/json',Accept:'application/x-ndjson'},
  body:JSON.stringify({provider:'ollama',messages:[{role:'user',content}]}),
 });
 const listing=await (await fetch(base+'/api/chat')).text();
 assert.ok(!listing.includes(marker));
 assert.ok(JSON.parse(listing).providers.some(p=>p.id==='ollama'&&p.available&&p.model===model));
 const response=await post(answerPrompt);
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-type'),/^application\/x-ndjson/);
 const stream=response.body.getReader();
 const first=await stream.read();
 assert.deepEqual(JSON.parse(Buffer.from(first.value).toString()),{delta:'ORBIT'});
 fixture.finish();
 let rest='';
 for(let next=await stream.read();!next.done;next=await stream.read())rest+=Buffer.from(next.value).toString();
 assert.deepEqual(rest.trim().split('\n').map(JSON.parse),[{delta:' continues into a complete reply.'},{done:true,model}]);
 const abort=new AbortController();
 const second=await post(cancelPrompt,abort.signal);
 const secondStream=second.body.getReader();
 assert.deepEqual(JSON.parse(Buffer.from((await secondStream.read()).value).toString()),{delta:'Cancellation fixture is streaming.'});
 abort.abort();
 await assert.rejects(secondStream.read(),{name:'AbortError'});
 await fixture.verifyCancellation();
});
