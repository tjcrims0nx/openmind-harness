// Derived from Blackfrost-AI's authorized-evidence.mjs at 92925a476328295470eb34c751102a696778e098.
// Host adapter: preserve one supervised child and the existing journal schema,
// including when desktop selects the pinned SDK. Apache-2.0 credit in bridge-audit/.
import {randomUUID} from 'node:crypto';
import {mkdir,lstat,realpath,stat} from 'node:fs/promises';
import {dirname,join,isAbsolute} from 'node:path';
import {TOOL_DEFS} from '../plugins/omjb-mcp/server.mjs';
import {openAuditJournal} from './bridge-audit/audit-journal.mjs';
import {validateArguments} from './bridge-audit/schema.mjs';

const schemas=new Map(TOOL_DEFS.map(t=>[t.name,t.inputSchema]));
const fault=(code,message)=>Object.assign(new Error(message),{code});
// Serialize only this host's transactions for the same canonical journal.
// The on-disk exclusive lock remains authoritative across processes. A
// cancelled HTTP request may return before its terminal record is synced
// and the writer lock is released; allow one bounded follow-up to wait for
// that entire transaction, not retry a tool call or remove a live lock.
const journalTurns=new Map();
async function withJournalTurn(path,work){
 const key=process.platform==='win32'?path.toLowerCase():path;
 let turn=journalTurns.get(key);
 if(!turn){turn={tail:Promise.resolve(),count:0};journalTurns.set(key,turn);}
 if(turn.count>=2)throw fault('EVIDENCE_UNAVAILABLE','Evidence journal busy');
 const previous=turn.tail;
 const {promise,resolve:release}=Promise.withResolvers();
 turn.tail=promise;
 turn.count++;
 try{await previous;return await work();}
 finally{
  turn.count--;
  if(turn.count===0)journalTurns.delete(key);
  release();
 }
}

export async function runAuthorizedEvidence({configPath,database,name,args,authorize,dispatch}){
 if(typeof authorize!=='function'||typeof dispatch!=='function')throw fault('EVIDENCE_DENIED','Authorization required');
 if(typeof database!=='string'||!isAbsolute(database))throw fault('EVIDENCE_UNAVAILABLE','Evidence database unavailable');
 const snapshot=structuredClone(args);
 const schema=schemas.get(name);
 const tool=schema?name:'unknown';
 // The profile directory is trusted operator-owned configuration, never a
 // request-provided path. Reject a symlink audit directory and insecure POSIX mode.
 const root=join(dirname(configPath),'omh-evidence-audit');
 await mkdir(root,{mode:0o700,recursive:true});
 const dir=await lstat(root);
 if(!dir.isDirectory()||(process.platform!=='win32'&&(dir.uid!==process.getuid()||(dir.mode&0o077))))
  throw fault('EVIDENCE_UNAVAILABLE','Private audit directory required');
 const path=join(await realpath(root),'calls.jsonl');
 const db=await realpath(database);
 const dbInfo=await stat(db);
 if(!dbInfo.isFile())throw fault('EVIDENCE_UNAVAILABLE','Evidence database unavailable');
 const normalize=p=>process.platform==='win32'?p.toLowerCase():p;
 for(const target of [path,path+'.salt',path+'.writer.lock']){
  if(normalize(db)===normalize(target))throw fault('EVIDENCE_UNAVAILABLE','Audit overlaps evidence');
  try{
   const info=await stat(target);
   if(info.dev===dbInfo.dev&&info.ino===dbInfo.ino)throw fault('EVIDENCE_UNAVAILABLE','Audit overlaps evidence');
  }catch(e){if(e.code!=='ENOENT')throw e;}
 }
 return withJournalTurn(path,async()=>{
 // Still fail closed if the exclusive journal lock cannot be acquired,
 // or the journal cannot be verified or durably written.
 const journal=await openAuditJournal(path);
 try{
  const id=randomUUID();
  const argsDigest=journal.digestArgs(snapshot);
  const record=phase=>journal.append({id,tool,phase,at:new Date().toISOString(),args_digest:argsDigest});
  await record('attempted');
  const valid=schema?validateArguments(schema,snapshot):{ok:false};
  if(!valid.ok){await record('denied');throw fault('EVIDENCE_INVALID','Invalid evidence tool or arguments');}
  Object.freeze(snapshot);
  let permitted=false;
  try{permitted=await authorize(Object.freeze({tool,arguments:snapshot}))===true;}catch{}
  await record(permitted?'permitted':'denied');
  if(!permitted)throw fault('EVIDENCE_DENIED','Evidence call denied');
  let result;
  try{result=await dispatch(tool,snapshot);}catch(e){await record(e?.code==='EVIDENCE_CANCELLED'?'cancelled':'transport_error');throw e;}
  if(result?.isError!==false||!Array.isArray(result.content)||result.content.length!==1||result.content[0]?.type!=='text'||typeof result.content[0].text!=='string'){
   await record('tool_error');throw fault('EVIDENCE_UNAVAILABLE','Evidence query failed');
  }
  let data;
  try{data=JSON.parse(result.content[0].text);}catch{await record('tool_error');throw fault('EVIDENCE_UNAVAILABLE','Evidence query failed');}
  await record('completed');
  return data;
 }finally{await journal.close();}
 });
}
