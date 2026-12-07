/** One-time native operation approvals shared by trusted local worker and dashboard.
 * State directory is operator-owned. This is not protection against a
 * malicious process running as the same OS user. No provider or renderer
 * credentials or prompts are stored by the read store. The separate, opt-in
 * create store temporarily contains the exact proposed text for operator review;
 * it is owner-only local state, not encrypted, and expired crash leftovers
 * are removed on the next transaction.
 */
import {readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {withStateLock} from './state-lock.mjs';

const ROLES=new Set(['planner','reviewer','tester']);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH=/^[0-9a-f]{64}$/;
const MAX_PENDING=16;
function validPath(path){
 return typeof path==='string'&&path.length>0&&path.length<=512&&
  path.split('/').every(segment=>/^[a-zA-Z0-9._-]+$/.test(segment)&&
   segment!=='.'&&segment!=='..'&&!segment.endsWith('.')&&
   !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment));
}
const validContent=content=>typeof content==='string'&&Buffer.byteLength(content)<=32000&&
 Buffer.from(content,'utf8').toString('utf8')===content;
const binding=r=>createHash('sha256').update(JSON.stringify([r.id,r.agent,r.name,r.path,r.expiresAt,
 ...(r.name==='workspace_create'?[r.content]:[])])).digest('hex');
function validRecord(r,kind){
 return r&&typeof r.id==='string'&&UUID.test(r.id)&&validPath(r.path)&&
  (kind==='read'?ROLES.has(r.agent)&&r.name==='workspace_read'&&!Object.hasOwn(r,'content'):
   r.agent==='implementer'&&r.name==='workspace_create'&&validContent(r.content))&&
  Number.isSafeInteger(r.expiresAt)&&typeof r.binding==='string'&&HASH.test(r.binding)&&r.binding===binding(r)&&
  ['pending','allow','deny'].includes(r.decision);
}
class NativeOperationApprovals{
 constructor(stateDir,{ttlMs=60000,pollMs=250}={},kind){
  if(typeof stateDir!=='string'||!stateDir||!Number.isInteger(ttlMs)||ttlMs<1000||ttlMs>120000||
     !Number.isInteger(pollMs)||pollMs<10||pollMs>1000)throw new TypeError('Invalid native approval configuration');
  if(!['read','create'].includes(kind))throw new TypeError('Invalid approval kind');
  this.kind=kind;
  this.file=join(stateDir,'native-'+kind+'-approvals.json');
  this.ttlMs=ttlMs;this.pollMs=pollMs;
 }
 async #transaction(work){
  return withStateLock(this.file,async()=>{
   let records;
   try{
    const parsed=JSON.parse(await readFile(this.file,'utf8'));
    if(parsed.version!==1||!Array.isArray(parsed.records)||parsed.records.length>MAX_PENDING||
      !parsed.records.every(record=>validRecord(record,this.kind))||new Set(parsed.records.map(r=>r.id)).size!==parsed.records.length)
     throw new Error('Invalid native approval store');
    records=parsed.records;
   }catch(error){
    if(error.code==='ENOENT')records=[];
    else throw new Error('Native approval store unavailable');
   }
   records=records.filter(r=>r.expiresAt>Date.now());
   const result=await work(records);
   const tmp=this.file+'.'+randomUUID()+'.tmp';
   try{
    await writeFile(tmp,JSON.stringify({version:1,records})+'\n',{mode:0o600,flag:'wx'});
    await rename(tmp,this.file);
   }finally{await rm(tmp,{force:true});}
   return result;
  });
 }
 async list(){
  return this.#transaction(records=>structuredClone(records.filter(r=>r.decision==='pending')));
 }
 async decide({id,binding:proof,decision}={}){
  if(typeof id!=='string'||!UUID.test(id)||typeof proof!=='string'||!HASH.test(proof)||
     !['allow','deny'].includes(decision))throw new TypeError('Invalid native approval decision');
  return this.#transaction(records=>{
   const request=records.find(r=>r.id===id);
   if(!request||request.binding!==proof||request.decision!=='pending'||request.expiresAt<=Date.now())return false;
   request.decision=decision;
   return true;
  });
 }
 async authorize(request,{signal}={}){
  if(!request||!request.args||!Object.hasOwn(request.args,'path')||!validPath(request.args.path))return false;
  const create=this.kind==='create';
  if(create?
    request.agent!=='implementer'||request.name!=='workspace_create'||Object.keys(request.args).length!==2||
      !Object.hasOwn(request.args,'content')||!validContent(request.args.content):
    !ROLES.has(request.agent)||request.name!=='workspace_read'||Object.keys(request.args).length!==1)return false;
  signal?.throwIfAborted();
  const record={id:randomUUID(),agent:request.agent,name:request.name,path:request.args.path,
   ...(create?{content:request.args.content}:{}),expiresAt:Date.now()+this.ttlMs,decision:'pending'};
  record.binding=binding(record);
  try{
   await this.#transaction(records=>{
    signal?.throwIfAborted();
    if(records.length>=MAX_PENDING)throw new Error('Native approval capacity reached');
    records.push(record);
   });
   while(Date.now()<record.expiresAt){
    signal?.throwIfAborted();
    const decision=await this.#transaction(records=>{
     const index=records.findIndex(r=>r.id===record.id);
     if(index===-1)return 'deny';
     const current=records[index];
     if(current.binding!==record.binding||current.expiresAt<=Date.now())return 'deny';
     if(current.decision==='pending')return 'pending';
     records.splice(index,1);
     return current.decision;
    });
    signal?.throwIfAborted();
    if(decision!=='pending')return decision==='allow'&&Date.now()<record.expiresAt;
    try{await delay(Math.min(this.pollMs,Math.max(1,record.expiresAt-Date.now())),undefined,{signal});}
    catch(error){signal?.throwIfAborted();throw error;}
   }
   return false;
  }finally{
   // A crash can leave an expired request on disk, but no future attempt
   // shares its random ID. Never reuse a decision after cancellation.
   await this.#transaction(records=>{
    const index=records.findIndex(r=>r.id===record.id);
    if(index!==-1)records.splice(index,1);
   }).catch(()=>{});
  }
 }
}

export class NativeReadApprovals extends NativeOperationApprovals{
 constructor(stateDir,options){super(stateDir,options,'read');}
}
// Separate store and approval domain. Not wired to the production queue or
// dashboard until the exact-content review UI and effect attribution land.
export class NativeCreateApprovals extends NativeOperationApprovals{
 constructor(stateDir,options){super(stateDir,options,'create');}
}
