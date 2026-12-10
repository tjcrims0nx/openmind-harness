// Portable and CLI only. Desktop uses the pinned SDK and does not package this transport.
export async function connectPortableEvidence(child,{allowed,timeout,pending}){
 let nextId=1,buffer='',closed=false;
 const disconnected=()=>new Error('Evidence MCP disconnected');
 function close(){
  if(closed)return;
  closed=true;
  child.stdout.off('data',onData);
  child.off('exit',close);
  child.off('error',close);
  for(const {reject,timer} of pending.values()){clearTimeout(timer);reject(disconnected());}
  pending.clear();
  buffer='';
 }
 function onData(chunk){
  buffer+=chunk;
  let idx;
  while((idx=buffer.indexOf('\n'))>=0){
   const line=buffer.slice(0,idx);buffer=buffer.slice(idx+1);
   if(!line.trim())continue;
   let msg;
   try{msg=JSON.parse(line);}catch{continue;}
   if(msg.id===undefined||!pending.has(msg.id))continue;
   const {resolve,reject,timer}=pending.get(msg.id);
   pending.delete(msg.id);
   clearTimeout(timer);
   if(msg.error)reject(new Error(msg.error.message||'MCP request failed'));
   else resolve(msg.result);
  }
 }
 function request(method,params,timeoutMs=timeout){
  return new Promise((resolve,reject)=>{
   if(closed||!child.stdin.writable)return reject(disconnected());
   const id=nextId++;
   const timer=setTimeout(()=>{
    pending.delete(id);
    reject(new Error('Evidence MCP request timed out'));
    // Advisory cancellation is scoped to this connection only.
    if(method==='tools/call'&&!closed&&child.stdin.writable){
     try{child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:id,reason:'Request timed out'}})+'\n',()=>{});}catch{}
    }
   },timeoutMs);
   pending.set(id,{resolve,reject,timer});
   child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',error=>{
    if(error){clearTimeout(timer);pending.delete(id);reject(error);}
   });
  });
 }
 if(child.exitCode!==null||child.signalCode!==null)throw disconnected();
 child.stdout.on('data',onData);
 child.once('exit',close);
 child.once('error',close);
 try{
  const init=await request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'openmind-harness',version:'0.1.0'}});
  if(init?.serverInfo?.name!=='openmind-jailbreak-lab-evidence')throw new Error('Unexpected evidence MCP server identity');
  const names=new Set();
  const cursors=new Set();
  let cursor;
  do{
   const page=await request('tools/list',cursor===undefined?undefined:{cursor});
   if(!Array.isArray(page?.tools))throw new Error('Invalid evidence MCP tool list');
   for(const tool of page.tools){
    if(!allowed.includes(tool?.name)||names.has(tool.name))
     throw new Error('Evidence MCP offers tools outside the read-only set');
    names.add(tool.name);
   }
   cursor=page.nextCursor;
   // Each continuation must make progress. Unique allowlisted names bound
   // the number of nonempty pages even if a server keeps issuing new cursors.
   if(cursor!==undefined){
    if(typeof cursor!=='string'||!cursor||!page.tools.length||cursors.has(cursor))
     throw new Error('Invalid evidence MCP tool list continuation');
    cursors.add(cursor);
   }
  }while(cursor!==undefined);
  if(names.size!==allowed.length)throw new Error('Incomplete evidence MCP read-only tool set');
  return Object.freeze({
   tools:Object.freeze([...names]),ping:timeoutMs=>request('ping',undefined,timeoutMs),
   call:(name,args,{timeout:timeoutMs})=>request('tools/call',{name,arguments:args},timeoutMs),
   async close(){close();}
  });
 }catch(error){close();throw error;}
}
