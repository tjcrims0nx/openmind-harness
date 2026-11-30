/** Serialized daemon lock acquisition with atomic stale-lock reclaim.
 *
 * Blocker 1: the old code read a lock, checked its pid, then removed it
 * with an unconditional `rm`. Two simultaneous startups could both read
 * a dead pid, and the second one's `rm` could delete the first one's
 * newly acquired lock, leaving two daemons running.
 *
 * This module closes that race by serializing all startups on a
 * separate recovery lock (`daemon.lock.acquire`), held across check,
 * reclaim, and acquire — and by writing the winner's pid into the
 * daemon lock BEFORE the recovery lock is released, so the lock file
 * is never observed empty.
 *
 * Two subtleties, both found by testing:
 * - Reclaiming the RECOVERY lock itself with a rename is unsafe: the
 *   rename frees the path, so a second starter can open a new recovery
 *   file while the first still holds its (renamed) handle, and both
 *   then proceed to the daemon lock at once. The recovery lock is
 *   therefore never renamed: a contender only removes it with a direct
 *   `rm` when its pid is provably dead (its holder is gone, so no one
 *   is in the critical section), and otherwise waits. Two contenders
 *   removing it at once is safe — only one wins the atomic `open('wx')`.
 * - `reclaimStaleLock` (rename-to-claim) is only safe while the caller
 *   already holds the recovery lock, because then no other starter can
 *   open the lock path while it is renamed away. It is used exactly
 *   there, for the daemon lock, and nowhere else in production.
 *   A live lock is restored with `link()` — which fails EEXIST if a
 *   new lock appeared at the lock path, so the live lock is never
 *   overwritten. A dead owner's claim is deleted, never the lock path.
 *
 * `onChecked` is a test seam only: it runs after the pid check, before
 * the claim is resolved, so a test can deterministically interleave a
 * live lock appearing mid-reclaim and prove it survives. It is never
 * used in production.
 */
import {open,readFile,rm,rename,link,readdir,stat} from 'node:fs/promises';
import {dirname,basename,join as joinPath} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isProcessAlive} from './state-recovery.mjs';

async function restoreClaim(claim,lockPath){
 // Atomic restore: link() creates the lock path only if it does not
 // already exist. If a new live lock appeared while we held the claim,
 // link fails EEXIST and we discard the claim instead of overwriting it.
 try{await link(claim,lockPath);await rm(claim,{force:true});return;}
 catch(error){
  if(error&&error.code==='EEXIST'){await rm(claim,{force:true});return;}
  try{await rename(claim,lockPath);}
  catch{await rm(claim,{force:true});}
 }
}

// Reclaim a stale lock atomically. Returns true only when the lock's
// owner was provably dead and the claim was deleted. Returns false when
// the lock was live, unparseable, already gone, or claimed by another
// process. Never removes a lock file at lockPath directly.
export async function reclaimStaleLock(lockPath,{onChecked}={}){
 const claim=lockPath+'.claim-'+process.pid+'-'+randomUUID().slice(0,8);
 try{await rename(lockPath,claim);}
 catch(error){if(error&&error.code==='ENOENT')return false;throw error;}
 let parsed;
 try{parsed=JSON.parse(await readFile(claim,'utf8'));}
 catch{
  await restoreClaim(claim,lockPath);
  return false;
 }
 if(!parsed||!Number.isInteger(parsed.pid)||parsed.pid<=0||isProcessAlive(parsed.pid)){
  await restoreClaim(claim,lockPath);
  return false;
 }
 if(typeof onChecked==='function')await onChecked(parsed,claim);
 // Owner is dead. Delete only the claim file; a live lock that appeared
 // at lockPath while we held the claim is untouched.
 await rm(claim,{force:true});
 return true;
}

// Remove claim files abandoned by a crashed claimant. A claim is only
// ever held for milliseconds, so one older than maxAgeMs is orphaned;
// a claim younger than that is left alone.
export async function cleanOrphanClaims(lockPath,{maxAgeMs=60000}={}){
 const dir=dirname(lockPath);
 const prefix=basename(lockPath)+'.claim-';
 let names;
 try{names=await readdir(dir);}catch{return;}
 const now=Date.now();
 for(const name of names){
  if(!name.startsWith(prefix))continue;
  try{
   const info=await stat(joinPath(dir,name));
   if(now-info.mtimeMs>maxAgeMs)await rm(joinPath(dir,name),{force:true});
  }catch{}
 }
}

// Read the pid recorded in a lock file, or null when the file is
// missing, unparseable, or has no usable pid.
async function readLockPid(path){
 try{
  const parsed=JSON.parse(await readFile(path,'utf8'));
  return parsed&&Number.isInteger(parsed.pid)&&parsed.pid>0?parsed.pid:null;
 }catch{return null;}
}

// Acquire the daemon lock, serialized with every other startup.
// Returns the open file handle, with the winner's pid already written
// into it. Throws when a live owner blocks, when the owner cannot be
// determined, or when recovery is still in progress after the bounded
// wait. Never removes a live lock.
export async function acquireDaemonLock(lockPath,{retries=200,delayMs=25}={}){
 await cleanOrphanClaims(lockPath);
 const recovery=lockPath+'.acquire';
 let recoveryHandle;
 // Serialize on the recovery lock. Never rename it to reclaim it: a
 // rename frees the path and a second starter could open a new
 // recovery file while the first still holds its renamed handle.
 // Instead, remove it directly only when its pid is provably dead;
 // its holder is then gone and cannot be in the critical section.
 for(let attempt=0;attempt<=retries;attempt++){
  try{
   recoveryHandle=await open(recovery,'wx',0o600);
   await recoveryHandle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));
   break;
  }catch(error){
   if(error.code!=='EEXIST')throw error;
   const pid=await readLockPid(recovery);
   if(pid!==null&&!isProcessAlive(pid))await rm(recovery,{force:true});
   if(attempt===retries)throw new Error('OMH daemon lock recovery in progress; verify no live worker before removing daemon.lock');
   await delay(delayMs);
  }
 }
 try{
  let handle;
  try{handle=await open(lockPath,'wx',0o600);}
  catch(error){
   if(error.code!=='EEXIST')throw error;
   // Holding the recovery lock, no other starter can open the daemon
   // lock path, so the rename-to-claim reclaim is safe here.
   if(!(await reclaimStaleLock(lockPath))){
    throw new Error('OMH daemon already locked; verify no live worker before removing daemon.lock',{cause:error});
   }
   try{handle=await open(lockPath,'wx',0o600);}
   catch(retryError){
    if(retryError.code==='EEXIST')throw new Error('OMH daemon already locked; verify no live worker before removing daemon.lock',{cause:retryError});
    throw retryError;
   }
  }
  // Write the pid before releasing the recovery lock, so the daemon
  // lock is never observed empty (an empty lock parses as unusable
  // and a contender would fail closed — or, worse, reclaim it).
  await handle.writeFile(JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));
  return handle;
 }finally{
  try{await recoveryHandle.close();}catch{}
  await rm(recovery,{force:true});
 }
}
