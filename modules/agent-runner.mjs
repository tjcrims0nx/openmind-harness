/** Retired agent compatibility helpers. Execution is exclusively through the native queue. */
import {resolve,isAbsolute} from 'node:path';
import {OMH_AGENTS} from './agent-roles.mjs';
export {OMH_AGENTS};
export function agentArgs({agent,prompt,workspace,model}={}){
 if(!OMH_AGENTS.includes(agent))throw new TypeError('Unknown OMH agent');
 if(typeof prompt!=='string'||!prompt.trim()||prompt.length>16000)throw new TypeError('Invalid agent prompt');
 if(typeof workspace!=='string'||!isAbsolute(workspace))throw new TypeError('Absolute workspace path required');
 if(model!==undefined&&(typeof model!=='string'||!/^[\w.-]+\/[\w.:-]+$/.test(model)))throw new TypeError('Invalid model');
 return ['run','--format','json','--agent',agent,'--dir',resolve(workspace),...(model?['--model',model]:[]),'--',prompt];
}
export function requireSuccessfulAgentRun(result) {
 if(result.timedOut)throw new Error('OpenCode agent timed out');
 if(result.outputTruncated)throw new Error('OpenCode agent exceeded its output limit');
 if(result.signal)throw new Error(`OpenCode agent was terminated by ${result.signal}`);
 if(result.exitCode!==0)throw new Error(`OpenCode agent exited with code ${result.exitCode}`);
 if(result.stderr?.includes('Falling back to default agent')){
  throw new Error('OpenCode did not select the requested OMH agent');
 }
 for(const line of result.stdout.split('\n')){
  let event;
  try{event=JSON.parse(line);}
  catch{continue;}
  if(event?.type==='error')throw new Error('OpenCode reported a session error');
 }
}
export async function runAgent({approved=false}={}){
 if(approved!==true)throw new Error('Native agent execution requires approval');
 throw new Error('Legacy agent engine retired; submit a new task with engine native and fresh approval');
}
