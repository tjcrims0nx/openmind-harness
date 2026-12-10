/** Explicit offline migration of the existing evidence audit journal.
 * Stop ALL old and new Harness processes before running. This is not a
 * live migration or a substitute for the journal's exclusive writer lock.
 * Blackfrost-AI's journal format, salt, ACL checks and implementation remain unchanged.
 */
import {lstat,mkdir,readFile,readdir,rename,rmdir,realpath} from 'node:fs/promises';
import {join,resolve,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {openAuditJournal,verifyJournal} from '../modules/bridge-audit/audit-journal.mjs';

async function absent(path){
 try{await lstat(path);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}
}
async function privateDirectory(path){
 const s=await lstat(path);
 if(!s.isDirectory()||(process.platform!=='win32'&&(s.uid!==process.getuid()||(s.mode&0o077))))throw Error('Private audit directory required');
}
export async function migrateEvidenceAuditOffline(configHome,{offline=false}={}){
 if(offline!==true)throw Error('Explicit offline confirmation required');
 if(typeof configHome!=='string'||!isAbsolute(configHome))throw Error('Absolute configuration home required');
 const home=await realpath(configHome);
 const oldProfile=join(home,'opencode'),newProfile=join(home,'openmind-harness');
 const source=join(oldProfile,'omh-evidence-audit'),target=join(newProfile,'omh-evidence-audit');
 if(!(await lstat(oldProfile)).isDirectory())throw Error('Legacy profile must be a real directory');
 await privateDirectory(source);
 if(!await absent(newProfile))throw Error('Destination profile already exists; refusing to overwrite or merge');
 const path=join(source,'calls.jsonl');
 if(!await absent(path+'.writer.lock'))throw Error('Audit writer lock exists; stop Harness and resolve the lock before migration');
 const names=(await readdir(source)).sort();
 if(JSON.stringify(names)!==JSON.stringify(['calls.jsonl','calls.jsonl.salt']))throw Error('Unexpected or incomplete audit directory');
 for(const name of names){
  const s=await lstat(join(source,name));
  if(!s.isFile()||s.nlink!==1)throw Error('Private regular audit files required');
 }
 const raw=await readFile(path,'utf8'),salt=await readFile(path+'.salt','utf8');
 const head=verifyJournal(raw);
 if(!/^[0-9a-f]{64}$/.test(salt.trim()))throw Error('Invalid audit salt');
 // Reuse the original journal's file ownership, ACL and integrity checks.
 const journal=await openAuditJournal(path);
 await journal.close();
 if(!await absent(path+'.writer.lock')||await readFile(path,'utf8')!==raw||await readFile(path+'.salt','utf8')!==salt)throw Error('Audit changed during offline verification');
 // Reserve a new profile exclusively. Never replace an existing profile.
 await mkdir(newProfile,{mode:0o700});
 try{
  await rename(source,target);
 }catch(error){
  await rmdir(newProfile).catch(()=>{});
  throw error;
 }
 return {records:head.count,head:head.previous,target};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length!==3||process.argv[2]!=='--offline')throw Error('Stop all Harness processes, then pass --offline');
 const result=await migrateEvidenceAuditOffline(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),{offline:true});
 console.log(JSON.stringify(result));
}
