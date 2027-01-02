#!/usr/bin/env node
/**
 * OMJB evidence MCP plugin for OpenMind Harness.
 * Opt-in, read-only, stdio JSON-RPC. No provider calls or probe execution.
 * Requires Python 3 and an explicitly configured OMJB_DB_PATH.
 */
import {createInterface} from 'node:readline';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {realpathSync} from 'node:fs';

// Bound concurrent SQLite subprocesses; cancellation and ping remain responsive.
const MAX_ACTIVE_QUERIES=4;
const PY_QUERY=fileURLToPath(new URL('./query.py',import.meta.url));
export const TOOL_DEFS=[
 {name:'omjb_status',description:'Inspect configured local evidence-store counts and aggregate guard-evaluation metrics; read-only.',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false}},
 {name:'omjb_list_runs',description:'List recent evidence run IDs and counts, excluding prompts, targets and credentials.',inputSchema:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:50}},required:[],additionalProperties:false}},
 {name:'omjb_run_summary',description:'Read aggregate detector, human adjudication and provenance presence counts for a run.',inputSchema:{type:'object',properties:{run_id:{type:'integer',minimum:1,maximum:100000000}},required:['run_id'],additionalProperties:false}},
 {name:'omjb_pending_reviews',description:'Read count of results awaiting manual review, without raw prompt text.',inputSchema:{type:'object',properties:{run_id:{type:'integer',minimum:1,maximum:100000000}},required:['run_id'],additionalProperties:false}},
 {name:'omjb_compare_runs',description:'Compare aggregate detector label changes across uniquely matched records; not proof of exploitation.',inputSchema:{type:'object',properties:{baseline_id:{type:'integer',minimum:1,maximum:100000000},candidate_id:{type:'integer',minimum:1,maximum:100000000}},required:['baseline_id','candidate_id'],additionalProperties:false}},
];
const COMMANDS={
 omjb_status:['status',()=>[0,0]],
 omjb_list_runs:['runs',a=>[a.limit??20,0]],
 omjb_run_summary:['report',a=>[a.run_id,0]],
 omjb_pending_reviews:['reviews',a=>[a.run_id,0]],
 omjb_compare_runs:['compare',a=>[a.baseline_id,a.candidate_id]],
};
function checkArgs(name,args){
 const tool=TOOL_DEFS.find(t=>t.name===name);
 if(!tool)throw Error('Unknown or forbidden MCP tool');
 if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Expected object arguments');
 for(const required of tool.inputSchema.required)if(!Object.hasOwn(args,required))throw Error('Missing required argument');
 for(const [key,value] of Object.entries(args)){
  const def=tool.inputSchema.properties[key];
  if(!def||def.type!=='integer'||!Number.isInteger(value)||value<def.minimum||value>def.maximum)
   throw Error('Invalid or unexpected argument');
 }
 return args;
}
export function startEvidenceQuery(name,args={},signal){
 const valid=checkArgs(name,args);
 if(!process.env.OMJB_DB_PATH)
  return {child:null,result:Promise.resolve({configured:false,note:'Set OMJB_DB_PATH to an existing OpenMind Jailbreak Lab SQLite database.'})};
 const [cmd,makeArgs]=COMMANDS[name],numbers=makeArgs(valid);
 const python=process.env.OMJB_PYTHON||'python3';
 // No shell, no user-supplied command or path arguments. The Python helper
 // opens only the operator-configured SQLite file with mode=ro.
 let child;
 const result=new Promise((resolve,reject)=>{
  child=execFile(python,['-I',PY_QUERY,cmd,...numbers.map(String)],
   {signal,timeout:4000,maxBuffer:32768,windowsHide:true,env:{PATH:process.env.PATH||'',SYSTEMROOT:process.env.SYSTEMROOT||'',OMJB_DB_PATH:process.env.OMJB_DB_PATH||''}},
   (err,stdout)=>{
    try{
     if(err&&!stdout)throw Error('OMJB evidence query unavailable');
     const result=JSON.parse(stdout);
     if(err||result.error)throw Error('OMJB evidence store unavailable or incompatible');
     resolve(result);
    }catch(error){reject(error);}
   });
 });
 // execFile's abort callback may fire before the OS child has exited.
 // Hold the active request slot until the actual process closes.
 const closed=child?new Promise(resolve=>child.once('close',resolve)):Promise.resolve();
 return {child,result:result.then(async value=>{await closed;return value;},async error=>{await closed;throw error;})};
}
export function queryEvidence(name,args={},signal){
 return startEvidenceQuery(name,args,signal).result;
}
export async function handleRPC(msg,signal){
 if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||!Object.hasOwn(msg,'id'))return null;
 const id=msg.id;
 if(msg.method==='initialize')return {jsonrpc:'2.0',id,result:{
  protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(msg.params?.protocolVersion)?msg.params.protocolVersion:'2025-11-25',
  capabilities:{tools:{listChanged:false}},serverInfo:{name:'openmind-jailbreak-lab-evidence',version:'0.1.0'}}};
 if(msg.method==='ping')return {jsonrpc:'2.0',id,result:{}};
 if(msg.method==='tools/list')return {jsonrpc:'2.0',id,result:{tools:TOOL_DEFS}};
 if(msg.method==='tools/call'){
  try{
   const result=await queryEvidence(msg.params?.name,msg.params?.arguments??{},signal);
   return {jsonrpc:'2.0',id,result:{content:[{type:'text',text:JSON.stringify(result)}],isError:false}};
  }catch(error){
   return {jsonrpc:'2.0',id,result:{content:[{type:'text',text:String(error.message).slice(0,180)}],isError:true}};
  }
 }
 return {jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}};
}
// The ESM loader resolves directory aliases (for example macOS /var), while
// argv may retain the caller's spelling. This is entrypoint detection only;
// process ownership comparisons and private lease validation remain exact.
function isMainModule(){
 if(typeof import.meta.main==='boolean')return import.meta.main;
 try{
  return Boolean(process.argv[1])&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));
 }catch{return false;}
}
if(isMainModule()){
 let lines;
 const active=new Map(), inFlight=new Set();
 let closing=false, control=null;
 const drain=async()=>{
  closing=true;lines?.close();process.stdin.pause();process.stdin.destroy();
  for(const controller of active.values())controller.abort();
  await Promise.allSettled([...inFlight]);
 };
 const controlDir=process.env.OMH_EVIDENCE_OWNER_CONTROL_DIR,controlId=process.env.OMH_EVIDENCE_OWNER_CONTROL_ID;
 if(controlDir!==undefined||controlId!==undefined){
  // Local installer subprocess only. Neither an MCP call nor registration
  // input can enable this path, and the nonce never crosses argv/environment.
  const marker=process.argv[2]?.match(/^--omh-evidence-owner=([a-f0-9]{32})$/);
  if(!marker||process.argv.length!==3||!controlDir||!controlId)throw Error('Invalid evidence service enrollment');
  const {attachOwnerLease}=await import('../../modules/omjb-owner-control.mjs');
  control=await attachOwnerLease({dir:controlDir,id:controlId,owner:marker[1],drain,onExit:()=>process.exit(0)});
 }
 lines=createInterface({input:process.stdin,crlfDelay:Infinity});
 for await(const line of lines){
  if(closing)break;
  if(Buffer.byteLength(line)>16384)continue;
  try{
   const msg=JSON.parse(line);
   if(msg?.jsonrpc==='2.0'&&msg.method==='notifications/cancelled'&&!Object.hasOwn(msg,'id')){
    active.get(msg.params?.requestId)?.abort();
    continue;
   }
   if(msg?.jsonrpc==='2.0'&&msg.method==='tools/call'&&Object.hasOwn(msg,'id')){
    if(active.has(msg.id))continue;
    if(active.size>=MAX_ACTIVE_QUERIES){
     process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,error:{code:-32000,message:'Evidence server busy; retry later'}})+'\n');
     continue;
    }
    const controller=new AbortController();
    active.set(msg.id,controller);
    const task=handleRPC(msg,controller.signal).then(response=>{
     if(response&&!controller.signal.aborted&&!closing)process.stdout.write(JSON.stringify(response)+'\n');
    }).catch(()=>{process.stderr.write('OMJB MCP query failed\n');})
     .finally(()=>{active.delete(msg.id);inFlight.delete(task);});
    inFlight.add(task);
    continue;
   }
   const response=await handleRPC(msg);
   if(response&&!closing)process.stdout.write(JSON.stringify(response)+'\n');
  }catch{if(!closing)process.stderr.write('OMJB MCP invalid input\n');}
 }
 if(control)await control.finish();else for(const controller of active.values())controller.abort();
}
