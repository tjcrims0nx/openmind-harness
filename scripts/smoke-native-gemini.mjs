/** Live native Gemini smoke. No OpenCode or simulated tool results. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomInt} from 'node:crypto';
import {TaskQueue} from '../modules/task-queue.mjs';
import {makeHandlers} from '../modules/queue-handlers.mjs';
if(!process.env.GEMINI_API_KEY)throw new Error('GEMINI_API_KEY required for live native smoke');
const root=await mkdtemp(join(tmpdir(),'omh-live-native-'));
try{
 process.env.OMH_WORKSPACE=root;
 process.env.OMH_STATE_DIR=root;
 const {runNativeStatusAgent}=await import('../modules/native-status-agent.mjs');
 const queue=new TaskQueue(join(root,'tasks.json'),makeHandlers(root,{stateDir:root}));
 const expected=randomInt(1,10);
 for(let i=0;i<expected;i++)await queue.enqueue('workspace.read',{path:'unused'});
 let authorizations=0;
 const result=await runNativeStatusAgent({
  approved:true,
  prompt:'Call omh_status once to read the actual runtime counts. After receiving the tool result, reply with exactly QUEUED=<queued>;TOTAL=<taskCount> using the returned integers. Do not guess.'
 },{
  timeoutMs:90000,
  authorize:async ({name,args},{signal})=>{
   signal.throwIfAborted();
   authorizations++;
   return authorizations===1&&name==='omh_status'&&Object.keys(args).length===0;
  }
 });
 assert.equal(authorizations,1,'Expected exactly one separately authorized status call');
 assert.equal(result.toolCalls,1,'Expected a completed real MCP handler call');
 assert.equal(result.text.trim(), 'QUEUED='+expected+';TOTAL='+expected,'Provider did not return the exact tool-derived counts');
 console.log('PASS: live native Gemini received real runtime MCP status counts without OpenCode.');
}finally{
 await rm(root,{recursive:true,force:true});
}
