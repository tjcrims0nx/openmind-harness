import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {runNativeAgent} from './native-agent-runner.mjs';

const input={agent:'reviewer',prompt:'Review this example',workspace:tmpdir(),model:'openai/gpt-test',approved:true};
const env={OPENAI_API_KEY:'fixture-provider-key',OMH_CHAT_OPENAI_MODEL:'gpt-test',OMH_DASHBOARD_ADMIN_TOKEN:'not-for-provider',GEMINI_API_KEY:'other-provider-key'};
async function fixture(t,handler){
 const server=createServer(handler);
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 return {env,endpoints:{openai:'http://127.0.0.1:'+server.address().port+'/chat'}};
}
test('native session calls a real HTTP endpoint without spawning OpenCode or exposing other credentials',async t=>{
 let received;
 const options=await fixture(t,async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  received={headers:req.headers,body:JSON.parse(Buffer.concat(chunks))};
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'Review complete'}}]}));
 });
 const result=await runNativeAgent(input,options);
 assert.equal(result.exitCode,0);
 assert.equal(result.capabilities,'text-only');
 assert.equal(result.agent,'reviewer');
 assert.equal(result.model,'gpt-test');
 assert.match(result.stdout,/Review complete/);
 assert.equal(received.headers.authorization,'Bearer fixture-provider-key');
 assert.doesNotMatch(JSON.stringify(received),/not-for-provider|other-provider-key/);
 assert.equal(received.body.messages[0].role,'system');
 assert.match(received.body.messages[0].content,/no tool access/);
 assert.equal(received.body.messages[1].content,input.prompt);
 assert.equal(received.body.tools,undefined);
 assert.doesNotMatch(JSON.stringify(result),/fixture-provider-key|not-for-provider/);
});
test('native sessions reject unauthorized work, unknown agents and unconfigured models before network access',async()=>{
 for(const [patch,pattern] of [[{approved:false},/approval/],[{agent:'unknown'},/Unknown/],[{model:'openai/not-configured'},/not configured/],[{workspace:'relative'},/Absolute/]]){
  await assert.rejects(runNativeAgent({...input,...patch},{env}),pattern);
 }
 await assert.rejects(runNativeAgent(input,{env:{}}),/not configured/);
});
test('native sessions fail closed on tool requests and incomplete replies',async t=>{
 let response={choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'call1'}],content:'text'}}]};
 const options=await fixture(t,(req,res)=>res.end(JSON.stringify(response)));
 await assert.rejects(runNativeAgent(input,options),/Unsupported or incomplete/);
 response={choices:[{finish_reason:'length',message:{content:'partial'}}]};
 await assert.rejects(runNativeAgent(input,options),/Unsupported or incomplete/);
});
test('native sessions enforce response size limits',async t=>{
 const options=await fixture(t,(req,res)=>res.end('x'.repeat(1048577)));
 await assert.rejects(runNativeAgent(input,options),/output limit/);
});
test('native sessions cancel real in-flight requests and enforce deadlines',async t=>{
 let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const options=await fixture(t,()=>entered());
 const controller=new AbortController();
 const pending=runNativeAgent(input,{...options,signal:controller.signal});
 await started;
 controller.abort(new Error('user cancelled'));
 await assert.rejects(pending,/user cancelled/);
 await assert.rejects(runNativeAgent({...input,timeoutMs:1000},options),/timed out/);
});
