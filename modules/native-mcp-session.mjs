/** Native agent MCP access: explicit session approval and a metadata-only allowlist.
 * Uses the actual OMH MCP dispatcher; no new tools or shell execution.
 * The model cannot select the runtime context, grant approval or extend the list.
 */
import {isAbsolute} from 'node:path';
import {ToolPolicy} from './tool-policy.mjs';
import {handleRPC} from '../scripts/omh-mcp.mjs';
const READ_ONLY=Object.freeze(['omh_status','omh_task_list']);
export function createNativeMcpSession({workspace,stateDir,approved=false}={}){
 if(approved!==true)throw Error('Native MCP session requires approval');
 if(typeof workspace!=='string'||!isAbsolute(workspace)||typeof stateDir!=='string'||!isAbsolute(stateDir))throw Error('Absolute runtime paths required');
 const context=Object.freeze({workspace,state:stateDir});
 const policy=new ToolPolicy({allow:READ_ONLY});
 let id=0,initialized=false;
 async function rpc(method,params){
  const requestId=++id;
  const response=await handleRPC({jsonrpc:'2.0',id:requestId,method,params},context);
  if(response?.id!==requestId||response.error||!response.result)throw Error('Native MCP request failed');
  return response.result;
 }
 return Object.freeze({
  async initialize(){
   const init=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'omh-native-agent',version:'0.1.0'}});
   if(init.serverInfo?.name!=='omh-runtime')throw Error('Unexpected native MCP identity');
   const listing=await rpc('tools/list');
   const tools=listing.tools?.filter(tool=>READ_ONLY.includes(tool.name));
   if(!Array.isArray(tools)||tools.length!==READ_ONLY.length||new Set(tools.map(t=>t.name)).size!==READ_ONLY.length)throw Error('Incomplete native MCP metadata tools');
   initialized=true;
   return structuredClone(tools);
  },
  async call(name,args={}){
   if(!initialized)throw Error('Native MCP session not initialized');
   policy.require(name);
   if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length!==0)throw Error('Native MCP metadata tools take no arguments');
   const result=await rpc('tools/call',{name,arguments:{}});
   if(result.isError!==false||result.content?.length!==1||result.content[0].type!=='text')throw Error('Native MCP tool failed');
   const text=result.content[0].text;
   if(typeof text!=='string'||Buffer.byteLength(text)>262144)throw Error('Native MCP output limit exceeded');
   return JSON.parse(text);
  }
 });
}
