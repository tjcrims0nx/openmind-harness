import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TaskQueue} from './task-queue.mjs';
import {makeHandlers} from './queue-handlers.mjs';
import {createNativeMcpSession} from './native-mcp-session.mjs';
async function context(t){
 const workspace=await mkdtemp(join(tmpdir(),'omh-native-mcp-'));
 t.after(()=>rm(workspace,{recursive:true,force:true}));
 return {workspace,stateDir:join(workspace,'.omh'),approved:true};
}
test('native MCP negotiates actual server and reads isolated real queue metadata',async t=>{
 const ctx=await context(t);
 const file=join(ctx.stateDir,'tasks.json');
 const queue=await new TaskQueue(file,makeHandlers(ctx.workspace,{stateDir:ctx.stateDir})).load();
 const task=await queue.enqueue('workspace.read',{path:'private-workspace-file'});
 const session=createNativeMcpSession(ctx);
 await assert.rejects(session.call('omh_status'),/not initialized/);
 const tools=await session.initialize();
 assert.deepEqual(tools.map(t=>t.name).sort(),['omh_status','omh_task_list']);
 assert.deepEqual(await session.call('omh_status'),{queued:1,taskCount:1});
 const records=await session.call('omh_task_list');
 assert.equal(records.length,1);
 assert.equal(records[0].id,task.id);
 assert.equal(records[0].status,'queued');
 assert.doesNotMatch(JSON.stringify(records),/private-workspace-file/);
 const other=createNativeMcpSession(await context(t));
 await other.initialize();
 assert.deepEqual(await other.call('omh_status'),{queued:0,taskCount:0});
});
test('native MCP denies mutations, secret-bearing tools and argument injection',async t=>{
 const ctx=await context(t);
 assert.throws(()=>createNativeMcpSession({...ctx,approved:false}),/approval/);
 const session=createNativeMcpSession(ctx);
 await session.initialize();
 const file=join(ctx.stateDir,'tasks.json');
 const queue=await new TaskQueue(file,makeHandlers(ctx.workspace,{stateDir:ctx.stateDir})).load();
 await queue.enqueue('workspace.read',{path:'notes.txt'});
 const before=await readFile(file,'utf8');
 for(const name of ['omh_queue_read','omh_agent_send','omh_skill_propose','omh_memory_search','omh_trace_recent','sandbox.exec','agent.run']){
  await assert.rejects(session.call(name,{approved:true}),/Tool denied/);
 }
 await assert.rejects(session.call('omh_status',{approved:true}),/no arguments/);
 assert.equal(await readFile(file,'utf8'),before);
});
