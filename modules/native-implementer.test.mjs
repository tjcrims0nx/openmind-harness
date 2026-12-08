import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runNativeImplementer} from './native-implementer.mjs';
const workspace=await mkdtemp(join(tmpdir(),'omh-implementer-'));
after(()=>rm(workspace,{recursive:true,force:true}));
await writeFile(join(workspace,'source.txt'),'existing source');
const input={prompt:'Create a new note',workspace,approved:true};
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const reply=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
const proposal=(name,args)=>({functionCall:{name,args}});
test('native implementer reads and creates real files with separate exact approvals',async()=>{
 let turns=0;const approvals=[];
 const result=await runNativeImplementer(input,{env,authorize:async request=>{approvals.push(request);return true;},
  fetchImpl:async(url,options)=>{
   const body=JSON.parse(options.body);
   assert.deepEqual(body.tools[0].functionDeclarations.map(t=>t.name),['workspace_read','workspace_create']);
   if(++turns===1)return reply([proposal('workspace_read',{path:'source.txt'})]);
   if(turns===2){
    assert.equal(body.contents.at(-1).parts[0].functionResponse.response.content,'existing source');
    return reply([proposal('workspace_create',{path:'new.txt',content:'new note'})]);
   }
   assert.deepEqual(body.contents.at(-1).parts[0].functionResponse.response,{created:true,path:'new.txt'});
   return reply([{text:'Created new.txt'}]);
  }});
 assert.equal(await readFile(join(workspace,'new.txt'),'utf8'),'new note');
 assert.equal(result.toolCalls,2);assert.deepEqual(result.created,['new.txt']);
 assert.deepEqual(approvals.map(({name,args})=>({name,args})),[
  {name:'workspace_read',args:{path:'source.txt'}},{name:'workspace_create',args:{path:'new.txt',content:'new note'}}]);
});
test('no host approval, no per-call approval, and cancellation prevent creation',async()=>{
 let turns=0;
 const fetchImpl=async()=>{turns++;return reply([proposal('workspace_create',{path:'denied.txt',content:'no'})]);};
 await assert.rejects(runNativeImplementer({...input,approved:false},{env,authorize:async()=>true,fetchImpl}),/host approval/);
 assert.equal(turns,0);
 await assert.rejects(runNativeImplementer(input,{env,authorize:async()=>false,fetchImpl}),/approval-required/);
 const controller=new AbortController();
 await assert.rejects(runNativeImplementer(input,{env,signal:controller.signal,authorize:async()=>{
  controller.abort(new Error('cancelled'));return true;
 },fetchImpl}),/cancelled/);
 assert.equal(turns,2);
 await assert.rejects(readFile(join(workspace,'denied.txt')), {code:'ENOENT'});
});
test('model cannot inject approval, execute commands, escape workspace or use Windows special paths',async()=>{
 let approvals=0;
 const invalid=[
  proposal('sandbox_exec',{command:'node'}),
  proposal('workspace_create',{path:'x.txt',content:'x',approved:true}),
  ...['../escape.txt','C:/escape.txt','x.txt:stream','CON.txt','foo\\bar','/absolute.txt'].map(path=>proposal('workspace_create',{path,content:'x'}))
 ];
 for(const part of invalid)await assert.rejects(runNativeImplementer(input,{env,authorize:async()=>{approvals++;return true;},
  fetchImpl:async()=>reply([part])}),/proposal denied/);
 assert.equal(approvals,0);
});
test('existing workspace policy denies sensitive files and exclusive create refuses overwrite',async()=>{
 const options={env,authorize:async()=>true};
 await assert.rejects(runNativeImplementer(input,{...options,fetchImpl:async()=>reply([proposal('workspace_create',{path:'.env',content:'x'})])}),/Sensitive path denied/);
 await assert.rejects(runNativeImplementer(input,{...options,fetchImpl:async()=>reply([proposal('workspace_create',{path:'source.txt',content:'replacement'})])}),{code:'EEXIST'});
 assert.equal(await readFile(join(workspace,'source.txt'),'utf8'),'existing source');
});
