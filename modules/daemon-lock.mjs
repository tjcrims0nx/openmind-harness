// Local filesystem startup gate. Publish a populated directory atomically.
// Cleanup can unlink only a unique owner marker and remove only an empty
// directory. A stale observation cannot remove a replacement's marker.
import {mkdir,readFile,writeFile,rm,rmdir,rename,link,readdir} from 'node:fs/promises';
import {dirname,basename,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isProcessAlive} from './state-recovery.mjs';

const ownerPattern=/^owner-(\d+)-[a-f0-9-]{36}$/;

async function removeEmptyGate(gate){
 try{await rmdir(gate);}
 catch(error){
  if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code))throw error;
 }
}

async function recoverGate(gate,onAbandonedGate){
 let entries;
 try{entries=await readdir(gate);}
 catch(error){if(error.code==='ENOENT')return;throw error;}
 if(entries.length===0){await removeEmptyGate(gate);return;}
 // A gate owned by a live daemon holds exactly one marker naming that
 // daemon. Any other entry is stray: it cannot belong to a live owner,
 // because a live owner's gate always carries its valid marker. So a
 // gate with no live valid owner is abandoned — whether its owner died
 // or it holds only stray entries — and recovery removes every entry.
 // A gate with a live valid owner is never touched, and a gate with
 // several valid markers is an inconsistent state that is left alone.
 const owners=entries.map(name=>({name,match:ownerPattern.exec(name)})).filter(e=>e.match);
 if(owners.length===1&&isProcessAlive(Number(owners[0].match[1])))return;
 if(owners.length>1)return;
 if(onAbandonedGate)await onAbandonedGate();
 for(const name of entries){
  await rm(join(gate,name),{force:true,recursive:true});
 }
 await removeEmptyGate(gate);
}

async function readLock(path){
 let bytes;
 try{bytes=await readFile(path,'utf8');}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
 try{return {pid:JSON.parse(bytes)?.pid};}
 catch{return {};}
}

function locked(){
 return new Error('OMH daemon already locked; verify no live worker before removing daemon.lock');
}

export async function acquireDaemonLock(lockPath,{retries=200,delayMs=25,onAbandonedGate,onBeforePublish,onBeforeStaleRemove,publishLink=link}={}){
 const gate=lockPath+'.acquire.d';
 const owner='owner-'+process.pid+'-'+randomUUID();
 const staged=gate+'.'+owner;
 await mkdir(staged,{mode:0o700});
 let acquired=false;
 try{
  await writeFile(join(staged,owner),JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}),{mode:0o600});
  for(let attempt=0;attempt<=retries;attempt++){
   try{await rename(staged,gate);acquired=true;break;}
   catch(error){
    // Windows can report EPERM/EACCES when the destination directory exists.
    if(!['EEXIST','ENOTEMPTY','EPERM','EACCES'].includes(error.code))throw error;
   }
   await recoverGate(gate,onAbandonedGate);
   if(attempt<retries)await delay(delayMs);
  }
  if(!acquired)throw new Error('OMH daemon lock recovery in progress; verify no live worker before removing daemon.lock');

  // A prior version could leave a recovery file or a renamed daemon lock.
  // Respect live and unreadable owners across upgrades.
  const legacy=await readLock(lockPath+'.acquire');
  if(legacy&&isProcessAlive(legacy.pid))throw locked();
  const prefix=basename(lockPath)+'.claim-';
  for(const name of await readdir(dirname(lockPath))){
   if(!name.startsWith(prefix))continue;
   const claim=await readLock(join(dirname(lockPath),name));
   if(claim&&isProcessAlive(claim.pid))throw locked();
  }
  const previous=await readLock(lockPath);
  if(previous){
   if(isProcessAlive(previous.pid))throw locked();
   // Test seam (no-op unless provided): invoked after reading a stale lock
   // record and before removing it, so a test can simulate a concurrent
   // old-version daemon replacing the lock file.
   if(onBeforeStaleRemove)await onBeforeStaleRemove();
   await rm(lockPath,{force:true});
  }

  // Publish the complete record only if the destination is still vacant.
  // A failed hard link has no overwrite fallback. When the filesystem
  // cannot create hard links, fail with a clear diagnostic (no absolute
  // paths) instead of the raw link error; the original error code is
  // preserved so callers can still branch on it.
  if(onBeforePublish)await onBeforePublish();
  try{await publishLink(join(gate,owner),lockPath);}
  catch(error){
   if(error.code==='EEXIST')throw locked();
   if(['EPERM','EOPNOTSUPP','ENOSYS','EXDEV','EMLINK'].includes(error.code)){
    const clean=new Error('OMH daemon lock requires hard links, which this filesystem does not support ('+error.code+')');
    clean.code=error.code;
    throw clean;
   }
   throw error;
  }
 }finally{
  if(acquired){
   await rm(join(gate,owner),{force:true});
   await removeEmptyGate(gate);
  }else{
   await rm(staged,{recursive:true,force:true});
  }
 }
}