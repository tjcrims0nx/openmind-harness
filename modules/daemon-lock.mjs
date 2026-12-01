// Local filesystem startup gate. Publish a populated directory atomically.
// Cleanup can unlink only a unique owner marker and remove only an empty
// directory. Unknown gate entries are quarantined for inspection, never
// deleted. A stale observation cannot remove a replacement's marker.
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

// Unknown gate entries are preserved for inspection, never deleted: they
// are moved aside into a quarantine directory next to the gate. A rename
// that finds its source already gone means another contender moved it
// first and is ignored; any other rename failure is fatal (fail closed).
// The diagnostic names only the quarantine directory basename, never an
// absolute path.
async function quarantineGateEntries(gate,names){
 if(names.length===0)return null;
 const quarantine=gate+'.quarantine-'+Date.now()+'-'+randomUUID().slice(0,8);
 await mkdir(quarantine,{mode:0o700});
 for(const name of names){
  try{await rename(join(gate,name),join(quarantine,name));}
  catch(error){
   if(error.code!=='ENOENT')throw error;
  }
 }
 console.error('OMH daemon lock: quarantined unknown startup-gate entries to '+basename(quarantine));
 return quarantine;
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
 // or it holds only stray entries. A gate with a live valid owner is
 // never touched, and a gate with several valid markers is an
 // inconsistent state that is left alone.
 const owners=entries.map(name=>({name,match:ownerPattern.exec(name)})).filter(e=>e.match);
 if(owners.length===1&&isProcessAlive(Number(owners[0].match[1])))return;
 if(owners.length>1)return;
 if(onAbandonedGate)await onAbandonedGate();
 // Unknown (non-marker) entries are preserved for inspection: they are
 // quarantined aside, never deleted. Only the dead owner's marker(s)
 // are removed, and only the empty gate is removed afterwards.
 const ownerNames=new Set(owners.map(e=>e.name));
 const unknown=entries.filter(name=>!ownerNames.has(name));
 await quarantineGateEntries(gate,unknown);
 for(const name of ownerNames){
  await rm(join(gate,name),{force:true});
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
   // Re-read before removing: a concurrent daemon from an older version
   // (which removes the lock unconditionally after its own stale read)
   // may have replaced the file after the first read. Never delete a
   // lock that is no longer the stale record just observed. Mixed-version
   // concurrent startup is not supported; the replacement is left intact
   // and startup is rejected with a clear diagnostic. A residual window
   // remains between this re-read and the removal, so this check narrows
   // the race but does not eliminate it — see docs/omh-runtime.md.
   const current=await readLock(lockPath);
   if(current&&current.pid!==previous.pid){
    throw new Error('OMH daemon lock changed during recovery; mixed-version concurrent startup is not supported');
   }
   if(current&&isProcessAlive(current.pid))throw locked();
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