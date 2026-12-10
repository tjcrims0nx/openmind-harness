import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {NativeCreateEffects} from './native-create-effects.mjs';
import {runNativeImplementer} from './native-implementer.mjs';

async function fixture(t){
 const workspace=await mkdtemp(join(tmpdir(),'omh-create-effects-'));
 t.after(()=>rm(workspace,{recursive:true,force:true}));
 const stateDir=join(workspace,'.omh');
 return {workspace,stateDir,journal:new NativeCreateEffects(stateDir)};
}
const env={GEMINI_API_KEY:'fixture-only',OMH_CHAT_GEMINI_MODEL:'test-model'};
const reply=parts=>Response.json({candidates:[{finishReason:'STOP',content:{role:'model',parts}}]});
const create=(path,content)=>reply([{functionCall:{name:'workspace_create',args:{path,content}}}]);
const input=f=>({prompt:'Create a new file',workspace:f.workspace,stateDir:f.stateDir,approved:true});

test('effect intent is observable before write and unresolved intent remains unknown after reopen',async t=>{
 const f=await fixture(t);
 const id=await f.journal.begin({path:'new.txt',content:'private example contents'});
 const reopened=new NativeCreateEffects(f.stateDir);
 assert.deepEqual((await reopened.list()).map(r=>[r.id,r.status,r.recordedOutcome]),[[id,'unknown',false]]);
 const intent=await reopened.inspect(id);
 assert.equal(intent.contentSha256,createHash('sha256').update('private example contents').digest('hex'));
 assert.ok(!JSON.stringify(intent).includes('private example contents'));
 await reopened.finish(id,'created');
 assert.equal((await f.journal.inspect(id)).status,'created');
 await assert.rejects(reopened.finish(id,'not-created'),{code:'EEXIST'});
 assert.equal((await f.journal.inspect(id)).status,'created');
});
test('actual native create is recorded even if provider fails after file creation',async t=>{
 const f=await fixture(t);
 let turns=0;
 await assert.rejects(runNativeImplementer(input(f),{env,authorize:async()=>true,
  fetchImpl:async()=>{
   if(++turns===1)return create('new.txt','created content');
   assert.equal(await readFile(join(f.workspace,'new.txt'),'utf8'),'created content');
   assert.equal((await f.journal.list())[0].status,'created');
   throw Error('provider disconnected after effect');
  }}));
 assert.equal(turns,2);
 const [effect]=await f.journal.list();
 assert.equal(effect.status,'created');
 assert.equal(effect.path,'new.txt');
 assert.equal(await readFile(join(f.workspace,'new.txt'),'utf8'),'created content');
});
test('exclusive creation failure reports no new effect and leaves original file untouched',async t=>{
 const f=await fixture(t);
 await writeFile(join(f.workspace,'existing.txt'),'original');
 await assert.rejects(runNativeImplementer(input(f),{env,authorize:async()=>true,
  fetchImpl:async()=>create('existing.txt','replacement')}),{code:'EEXIST'});
 assert.equal(await readFile(join(f.workspace,'existing.txt'),'utf8'),'original');
 assert.equal((await f.journal.list())[0].status,'not-created');
});
test('unavailable effect store prevents file creation before touching workspace',async t=>{
 const f=await fixture(t);
 await mkdir(f.stateDir);
 await writeFile(join(f.stateDir,'native-create-effects'),'not a directory');
 await assert.rejects(runNativeImplementer(input(f),{env,authorize:async()=>true,
  fetchImpl:async()=>create('never.txt','no effect')}));
 await assert.rejects(readFile(join(f.workspace,'never.txt')),{code:'ENOENT'});
});
test('corrupt or incomplete outcome is never interpreted as a safe retry',async t=>{
 const f=await fixture(t);
 const id=await f.journal.begin({path:'uncertain.txt',content:'example'});
 const file=join(f.stateDir,'native-create-effects',id+'.outcome.json');
 await writeFile(file,'{"version":1');
 assert.equal((await f.journal.inspect(id)).status,'unknown');
 await writeFile(file,'null');
 assert.equal((await f.journal.inspect(id)).status,'unknown');
});
