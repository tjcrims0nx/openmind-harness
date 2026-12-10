// Adapted from tjcrims0nx/omh-mcp-bridge src/evidence-client.mjs at
// 39b0f9a8d9872077524c5c99e5721aba1deff367. The desktop host owns the process;
// keep the upstream SDK client and read-only negotiation without another child.
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {deserializeMessage,serializeMessage} from '@modelcontextprotocol/sdk/shared/stdio.js';

export const bridgeRevision='39b0f9a8d9872077524c5c99e5721aba1deff367';
const allowed=Object.freeze(['omjb_status','omjb_list_runs','omjb_run_summary','omjb_pending_reviews','omjb_compare_runs']);
const limit=1024*1024;

// Adopt an already-spawned, operator-managed stdio child. Never expose paths,
// environment, the SDK client, or unmediated tool dispatch to the renderer.
function supervisedTransport(child){
 let closed=false,buffer=Buffer.alloc(0);
 const close=()=>{
  if(closed)return;
  closed=true;
  child.stdout.off('data',data);
  child.off('exit',close);
  child.off('error',close);
  transport.onclose?.();
 };
 const data=chunk=>{
  if(closed)return;
  buffer=Buffer.concat([buffer,chunk]);
  while(!closed){
   const end=buffer.indexOf(10);
   if(end<0){if(buffer.length>limit)close();return;}
   if(end>limit){close();return;}
   const line=buffer.subarray(0,end).toString('utf8');
   buffer=buffer.subarray(end+1);
   try{transport.onmessage?.(deserializeMessage(line));}
   catch{close();}
  }
 };
 const transport={
  async start(){
   if(child.exitCode!==null||child.signalCode!==null)throw new Error('Evidence MCP disconnected');
   child.once('exit',close);
   child.once('error',close);
   child.stdout.on('data',data);
  },
  async send(message){
   if(closed||!child.stdin.writable)throw new Error('Evidence MCP disconnected');
   await new Promise((resolve,reject)=>child.stdin.write(serializeMessage(message),error=>error?reject(error):resolve()));
  },
  async close(){close();}
 };
 return transport;
}

export async function connectSupervisedBridge(child,{timeout}){
 const client=new Client({name:'omh-evidence-sdk',version:'0.1.0'});
 const transport=supervisedTransport(child);
 try{
  await client.connect(transport,{timeout});
  if(client.getServerVersion()?.name!=='openmind-jailbreak-lab-evidence')throw new Error('Unexpected evidence MCP server identity');
  const seen=new Set(),cursors=new Set();
  let cursor;
  do{
   const page=await client.listTools(cursor?{cursor}:undefined,{timeout});
   for(const {name} of page.tools){
    if(!allowed.includes(name)||seen.has(name))throw new Error('Unexpected evidence tool');
    seen.add(name);
   }
   cursor=page.nextCursor;
   if(cursor!==undefined){
    if(!cursor||!page.tools.length||seen.size>=allowed.length||cursors.has(cursor))throw new Error('Invalid evidence tool pagination');
    cursors.add(cursor);
   }
  }while(cursor!==undefined);
  if(seen.size!==allowed.length)throw new Error('Incomplete evidence tools');
  return Object.freeze({
   tools:Object.freeze([...seen]),
   revision:bridgeRevision,
   ping:timeout=>client.ping({timeout}),
   async call(name,args,{signal,timeout}){
    if(!allowed.includes(name))throw new Error('Forbidden evidence tool');
    try{return await client.callTool({name,arguments:args},undefined,{signal,timeout});}
    catch(error){
     if(signal?.aborted)throw Object.assign(new Error('Evidence MCP request cancelled'),{code:'EVIDENCE_CANCELLED'});
     if(error?.code===-32001)throw new Error('Evidence MCP request timed out');
     throw new Error('Evidence MCP request failed');
    }
   },
   close:()=>client.close()
  });
 }catch(error){await client.close().catch(()=>{});throw error;}
}
