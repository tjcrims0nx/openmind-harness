// Internal lifecycle helper. No model tool or renderer binding exposes this module.
import {execFile} from 'node:child_process';
const phases=new Set(['open','query-assembly','query-options','query-construct','query-get','query-validate','argv','owner','stop']);
export function runOwnershipProbe(executable,args,env,timeout=12000){
 return new Promise(resolve=>{
  const child=execFile(executable,args,{env,windowsHide:true,timeout,maxBuffer:1024},(error,stdout,stderr)=>{
   // Retain *only* fixed progress labels. Never return exception text, arguments,
   // process command lines, paths or environment values to logs or the UI.
   let stage='startup';
   for(const line of (stderr??'').split(/\r?\n/)){
    if(line.startsWith('omh-owner:')&&phases.has(line.slice(10)))stage=line.slice(10);
   }
   const result=stdout.trim();
   if(!error&&['foreign','gone','stopped'].includes(result))return resolve({state:result});
   const reason=error?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'output-limit':
    error?.killed?'deadline':error?'helper-error':result==='blocked'?'inspection':'invalid-output';
   resolve({state:'blocked',reason:reason+':'+stage});
  });
  // No input is part of this protocol. execFile otherwise holds a writable
  // stdin pipe open until exit, which can deadlock a redirected console host.
  child.stdin?.end();
 });
}
