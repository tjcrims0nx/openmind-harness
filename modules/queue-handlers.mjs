/** Approved built-in task handlers. No arbitrary host process execution. */
import {runSandbox} from './sandbox.mjs';
import {TraceJournal} from './trace-journal.mjs';
import {ToolPolicy} from './tool-policy.mjs';
import {summarizeAgentEvents} from './agent-integration.mjs';
import {readFile,writeFile,mkdir,realpath} from 'node:fs/promises';
import {resolve,dirname,basename,sep,join} from 'node:path';
const SENSITIVE = /^(?:\.omh|\.git|\.env(?:\..*)?|\.ssh|\.gnupg|\.npmrc|auth\.json|credentials(?:\..*)?|id_[^/]+)$/i;
function denySensitivePath(root, path) {
 if(path.slice(root.length).split(sep).some(part=>SENSITIVE.test(part)||/\.(?:pem|key|p12)$/i.test(part))) {
  throw new Error('Sensitive path denied');
 }
}
const rootPath = (root,relative='') => {
 if(typeof relative!=='string'||relative.includes('\0'))throw new TypeError('Invalid path');
 const path=resolve(root,relative);
 if(path!==root&&!path.startsWith(root+sep))throw new Error('Path escapes workspace');
 denySensitivePath(root, path);
 return path;
};
async function prepareSandboxWorkspace(root, workspaceId) {
 await mkdir(root, {recursive:true});
 let directory=await realpath(root);
 for(const part of ['.omh','sandboxes',workspaceId]){
  directory=join(directory,part);
  try{await mkdir(directory,{mode:0o700});}
  catch(error){if(error.code!=='EEXIST')throw error;}
  if(await realpath(directory)!==directory)throw new Error('Sandbox workspace symlink denied');
 }
 return directory;
}
export function makeHandlers(workspace,{stateDir,nativeAgentHost}={}){
 if(typeof workspace!=='string')throw new TypeError('Workspace required');
 const root=resolve(workspace);
 const configuredState=stateDir&&resolve(stateDir);
 const policy=new ToolPolicy({allow:['workspace.read'],ask:['workspace.write','sandbox.exec','agent.run']});
 const verified=async (path,existing=false)=>{
  const rootReal=await realpath(root);
  const target=await realpath(existing?path:dirname(path));
  if(target!==rootReal&&!target.startsWith(rootReal+sep))throw new Error('Symlink escapes workspace');
  denySensitivePath(rootReal, target);
  const resolved=existing ? target : join(target, basename(path));
  if(configuredState){
   const stateReal=await realpath(configuredState).catch(error=>{
    if(error.code==='ENOENT')return configuredState;
    throw error;
   });
   if((stateReal===rootReal||stateReal.startsWith(rootReal+sep))&&
      (resolved===stateReal||resolved.startsWith(stateReal+sep))){
    throw new Error('Runtime state path denied');
   }
  }
  return resolved;
 };
 return {
  'workspace.read':async ({path})=>{policy.require('workspace.read');const p=await verified(rootPath(root,path),true);const data=await readFile(p,'utf8');if(data.length>100000)throw Error('File too large');return data;},
  'workspace.write':async ({path,content,approved})=>{policy.require('workspace.write',{approved});if(approved!==true)throw Error('Write approval required');if(typeof content!=='string'||content.length>100000)throw TypeError('Invalid content');await mkdir(root,{recursive:true});const p=await verified(rootPath(root,path));await writeFile(p,content,{flag:'wx',mode:0o600});return {path};},
  'sandbox.exec':Object.assign(async ({command,args=[],timeoutMs=30000,workspaceId='default',network=false},{signal,executionApproved,task}={})=>{
   policy.require('sandbox.exec',{approved:executionApproved});
   if(typeof workspaceId!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(workspaceId))throw TypeError('Invalid sandbox workspace id');
   const workspace=await prepareSandboxWorkspace(root,workspaceId);
   const audit=new TraceJournal(join(configuredState||join(root,'.omh'),'execution.jsonl'),{enabled:true,checkpointed:true});
   const fields={id:task.id,attempt:task.attempt};
   await audit.record('sandbox.started',fields);
   let status='failed';
   try{
    const result=await runSandbox({workspace,command,args,timeoutMs,signal,network});
    if(result.timedOut)throw new Error('Sandbox command timed out');
    if(result.outputTruncated)throw new Error('Sandbox command exceeded its output limit');
    if(result.signal)throw new Error(`Sandbox command was terminated by ${result.signal}`);
    if(result.exitCode!==0)throw new Error(`Sandbox exited with code ${result.exitCode}`);
    status='completed';
    return result;
   }catch(error){
    if(signal?.aborted&&error===signal.reason)status='cancelled';
    throw error;
   }finally{await audit.record('sandbox.finished',{...fields,status});}
  },{cancellable:true,executionScope:root}),
  'agent.run':Object.assign(async (input,{signal,task,recordEffect}={})=>{
   policy.require('agent.run',{approved:input.approved});
   if(input.engine==='native'){
    // The host supplies the authorization callback; task data cannot grant it.
    // Create capability is a separate trusted host grant. Never fall back to OpenCode.
    if(typeof nativeAgentHost?.authorize!=='function')throw Error('Native agent host authorization unavailable');
    const {runNativeReadOnlyAgent}=await import('./native-readonly-agent.mjs');
    const {configs,safeModel}=await import('../lib/provider-config.mjs');
    const env=nativeAgentHost.env??process.env;
    const model=safeModel(env,configs.find(c=>c.id==='gemini'));
    if(input.routing!==undefined|| (input.model!==undefined&&input.model!=='google/'+model&&input.model!=='gemini/'+model))
     throw Error('Native agent model or routing unsupported');
    const options={authorize:nativeAgentHost.authorize,env,signal,timeoutMs:input.timeoutMs??90000,fetchImpl:nativeAgentHost.fetchImpl};
    let result;
    if(input.agent==='implementer'&&typeof nativeAgentHost.authorizeCreate==='function'){
     if(!task||typeof recordEffect!=='function')throw Error('Native write requires durable queue attribution');
     if(input.useMemory===true||(input.memoryScope!==undefined&&input.memoryScope!=='project'))throw Error('Native implementer memory unsupported');
     const {runNativeImplementer}=await import('./native-implementer.mjs');
     result=await runNativeImplementer({prompt:input.prompt,workspace:root,stateDir:configuredState,approved:true},
      {...options,task,recordEffect,authorize:(request,context)=>request.name==='workspace_create'?
       nativeAgentHost.authorizeCreate(request,context):nativeAgentHost.authorize(request,context)});
    }else result=await runNativeReadOnlyAgent({agent:input.agent,prompt:input.prompt,workspace:root,
     stateDir:configuredState,useMemory:input.useMemory??false,memoryScope:input.memoryScope??'project',approved:true},options);
    const stdout=JSON.stringify({type:'text',part:{type:'text',text:result.text}})+'\n';
    return {engine:'native',agent:result.agent,model:result.model,toolCalls:result.toolCalls,
     ...(result.effectIds?{effectIds:result.effectIds,created:result.created}:{}),
     exitCode:0,signal:null,stdout,stderr:'',timedOut:false,outputTruncated:false,events:summarizeAgentEvents(stdout)};
   }
   if(input.engine!==undefined&&input.engine!=='opencode')throw Error('Unknown agent engine');
   // Persisted legacy tasks are never silently converted or executed.
   throw Error('Legacy agent engine retired; submit a new task with engine native and fresh approval');
  },{cancellable:true})
 };
}
