/** Native file-create effect journal. Local operator-owned state.
 * An intent is recorded before touching the workspace. A missing or invalid
 * outcome is UNKNOWN, never proof that a file was not created. No file
 * contents or provider credentials are persisted by this journal.
 */
import {mkdir,open,readFile,readdir} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH=/^[a-f0-9]{64}$/;
const sha256=value=>createHash('sha256').update(value,'utf8').digest('hex');
const validPath=path=>typeof path==='string'&&path.length>0&&path.length<=512&&!isAbsolute(path)&&!path.includes('\0');
const validTask=t=>t&&typeof t.id==='string'&&ID.test(t.id)&&Number.isSafeInteger(t.attempt)&&t.attempt>=1;
const validIntent=(r,id)=>r&&r.version===1&&r.id===id&&r.kind==='workspace_create'&&validPath(r.path)&&
 HASH.test(r.contentSha256)&&Number.isSafeInteger(r.bytes)&&r.bytes>=0&&r.bytes<=32000&&typeof r.at==='string'&&(r.task===undefined||validTask(r.task));
const outcomes=new Set(['created','not-created','unknown']);
async function exclusiveRecord(file,record){
 const handle=await open(file,'wx',0o600);
 try{await handle.writeFile(JSON.stringify(record)+'\n','utf8');await handle.sync();}
 finally{await handle.close();}
}
export class NativeCreateEffects{
 constructor(stateDir){
  if(typeof stateDir!=='string'||!isAbsolute(stateDir))throw new TypeError('Absolute effect state directory required');
  this.dir=join(stateDir,'native-create-effects');
 }
 async begin({path,content},{task}={}){
  if(!validPath(path)||typeof content!=='string'||Buffer.byteLength(content)>32000)throw new TypeError('Invalid create effect');
  if(task!==undefined&&!validTask(task))throw new TypeError('Invalid effect task attribution');
  await mkdir(this.dir,{recursive:true,mode:0o700});
  const id=randomUUID();
  const record={version:1,id,kind:'workspace_create',path,contentSha256:sha256(content),bytes:Buffer.byteLength(content),...(task?{task:{id:task.id,attempt:task.attempt}}:{}),at:new Date().toISOString()};
  await exclusiveRecord(join(this.dir,id+'.intent.json'),record);
  return id;
 }
 async finish(id,status){
  if(typeof id!=='string'||!ID.test(id)||!outcomes.has(status))throw new TypeError('Invalid create outcome');
  const intent=JSON.parse(await readFile(join(this.dir,id+'.intent.json'),'utf8'));
  if(!validIntent(intent,id))throw new Error('Invalid create intent');
  await exclusiveRecord(join(this.dir,id+'.outcome.json'),{version:1,id,status,at:new Date().toISOString()});
 }
 async inspect(id){
  if(typeof id!=='string'||!ID.test(id))throw new TypeError('Invalid create effect id');
  const intent=JSON.parse(await readFile(join(this.dir,id+'.intent.json'),'utf8'));
  if(!validIntent(intent,id))throw new Error('Invalid create intent');
  let outcome;
  try{
   const r=JSON.parse(await readFile(join(this.dir,id+'.outcome.json'),'utf8'));
   if(r&&r.version===1&&r.id===id&&outcomes.has(r.status)&&typeof r.at==='string')outcome=r;
  }catch(error){
   if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;
  }
  return {...intent,status:outcome?.status??'unknown',recordedOutcome:!!outcome};
 }
 async list(){
  let files;
  try{files=await readdir(this.dir);}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  // Do not silently omit corrupt intents. Operator must inspect them.
  return Promise.all(files.filter(name=>name.endsWith('.intent.json')).sort().map(name=>this.inspect(name.slice(0,-12))));
 }
}
