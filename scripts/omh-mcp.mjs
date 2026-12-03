#!/usr/bin/env node
/** OMH read-mostly MCP bridge. Never exposes execution or approval flags to a model. */
import {createInterface} from 'node:readline';
import {resolve,join} from 'node:path';
import {realpathSync} from 'node:fs';
import {TaskQueue} from '../modules/task-queue.mjs';
import {makeHandlers} from '../modules/queue-handlers.mjs';
import {MemoryStore} from '../modules/memory.mjs';
import {redact} from '../modules/trace.mjs';
import {TraceJournal} from '../modules/trace-journal.mjs';
import {SkillProposalStore} from '../modules/skill-proposals.mjs';
import {AgentBus} from '../modules/agent-bus.mjs';
import {diagnose} from '../modules/doctor.mjs';
const workspace=resolve(process.env.OMH_WORKSPACE||process.cwd());
const state=resolve(process.env.OMH_STATE_DIR||join(workspace,'.omh'));
const spec=(name,description,properties,required=[])=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}});
const str={type:'string'};
const TOOLS=[
 spec('omh_status','Read OMH task status.',{}),
 spec('omh_doctor','Check runtime prerequisites and whether Linux sandbox isolation works; does not execute user-provided commands.',{}),
 spec('omh_memory_search','Search approved, scoped OMH memory.',{query:str,scope:str},['query']),
 spec('omh_task_list','List queued OMH tasks and their statuses.',{}),
 spec('omh_queue_read','Queue a read-only workspace inspection task. A trusted worker processes it.',{path:str},['path']),
 spec('omh_trace_recent','Read redacted OMH trace summaries.',{limit:{type:'integer',minimum:1,maximum:100}}),
 spec('omh_skill_propose','Propose a skill for human review; does not publish it.',{name:str,description:str,instructions:str,evidence:str},['name','description','instructions']),
 spec('omh_skill_proposals','List pending and reviewed skill proposals.',{}),
 spec('omh_agent_send','Send an informational agent mailbox message.',{from:str,to:str,content:str},['from','to','content']),
 spec('omh_agent_inbox','Read mailbox messages addressed to an agent.',{agent:str},['agent']),
];
function validateToolArguments(name,args){
 const tool=TOOLS.find(item=>item.name===name);
 if(!tool)throw new Error('Unknown or forbidden MCP tool');
 if(!args||typeof args!=='object'||Array.isArray(args))throw new TypeError('Arguments must be an object');
 const schema=tool.inputSchema;
 for(const key of schema.required)if(!Object.hasOwn(args,key))throw new TypeError('Missing required argument: '+key);
 for(const [key,value] of Object.entries(args)){
  if(!Object.hasOwn(schema.properties,key))throw new TypeError('Unexpected argument: '+key);
  const property=schema.properties[key];
  if(property.type==='string'&&typeof value!=='string')throw new TypeError('Expected string: '+key);
  if(property.type==='integer'&&(!Number.isInteger(value)||(property.minimum!==undefined&&value<property.minimum)||(property.maximum!==undefined&&value>property.maximum)))throw new TypeError('Invalid integer: '+key);
 }
}
export async function callTool(name,args={}){
 validateToolArguments(name,args);
 const queue=await new TaskQueue(join(state,'tasks.json'),makeHandlers(workspace,{stateDir:state})).load();
 switch(name){
  case 'omh_status':return {queued:queue.list().filter(x=>x.status==='queued').length,taskCount:queue.list().length};
  case 'omh_doctor':return diagnose();
  case 'omh_memory_search': {
   const memory=await new MemoryStore(join(state,'memory.json')).load();
   return redact(memory.search(args.query,{scope:args.scope||'project'}));
  }
  case 'omh_task_list':return queue.list().map(({id,kind,status,createdAt,finishedAt})=>({id,kind,status,createdAt,finishedAt}));
  case 'omh_queue_read':return queue.enqueue('workspace.read',{path:args.path});
  case 'omh_trace_recent':return (await new TraceJournal(join(state,'audit.jsonl')).read({limit:args.limit||20}));
  case 'omh_skill_propose':return (await new SkillProposalStore(join(state,'skill-proposals.json')).load()).propose(args);
  case 'omh_skill_proposals':return (await new SkillProposalStore(join(state,'skill-proposals.json')).load()).list();
  case 'omh_agent_send': {
   const bus=await new AgentBus(join(state,'agent-bus.json')).load();
   return redact(await bus.send(args));
  }
  case 'omh_agent_inbox': {
   const bus=await new AgentBus(join(state,'agent-bus.json')).load();
   return redact(bus.inbox(args.agent));
  }
  default:throw new Error('Unknown or forbidden MCP tool');
 }
}
export async function handleRPC(msg){
 if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string')return null;
 if(!Object.hasOwn(msg,'id'))return null;
 const id=msg.id;
 try{
  let result;
  if(msg.method==='initialize'){const offered=msg.params?.protocolVersion;const version=['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(offered)?offered:'2025-11-25';result={protocolVersion:version,capabilities:{tools:{listChanged:false}},serverInfo:{name:'omh-runtime',version:'0.1.0'}};}
  else if(msg.method==='ping')result={};
  else if(msg.method==='tools/list')result={tools:TOOLS};
  else if(msg.method==='tools/call'){
   const {name,arguments:args={}}=msg.params||{};
   try{const output=await callTool(name,args);result={content:[{type:'text',text:JSON.stringify(output)}],isError:false};}
   catch(e){result={content:[{type:'text',text:String(e.message)}],isError:true};}
  }else return {jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}};
  return {jsonrpc:'2.0',id,result};
 }catch(e){return {jsonrpc:'2.0',id,error:{code:-32603,message:String(e.message)}};}
}
function isMainModule(){
 if(typeof import.meta.main==='boolean')return import.meta.main;
 // Earlier Node 22 versions lack import.meta.main. argv may name a symlink
 // whereas the ESM loader normally resolves the entry to its real path.
 if(!process.argv[1])return false;
 const entry=resolve(process.argv[1]);
 if(import.meta.filename===entry)return true;
 try{return import.meta.filename===realpathSync(entry);}
 catch{return false;}
}
if(isMainModule()){
 const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
 for await(const line of lines){
  if(Buffer.byteLength(line)>65536)continue;
  let request;
  try{request=JSON.parse(line);}
  catch{
   process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');
   continue;
  }
  const response=await handleRPC(request);
  if(response)process.stdout.write(JSON.stringify(response)+'\n');
 }
}
