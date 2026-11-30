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
 const owner=entries.length===1&&ownerPattern.exec(entries[0]);
 if(!owner||isProcessAlive(Number(owner[1])))return;
 if(onAbandonedGate)await onAbandonedGate();
 await rm(join(gate,entries[0]),{force:true});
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

export async function acquireDaemonLock(lockPath,{retries=200,delayMs=25,onAbandonedGate,onBeforePublish,publishLink=link}={}){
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
   await rm(lockPath,{force:true});
  }

  // Publish the complete record only if the destination is still vacant.
  // A failed hard link has no overwrite fallback.
  if(onBeforePublish)await onBeforePublish();
  try{await publishLink(join(gate,owner),lockPath);}
  catch(error){if(error.code==='EEXIST')throw locked();throw error;}
 }finally{
  if(acquired){
   await rm(join(gate,owner),{force:true});
   await removeEmptyGate(gate);
  }else{
   await rm(staged,{recursive:true,force:true});
  }
 }
}
