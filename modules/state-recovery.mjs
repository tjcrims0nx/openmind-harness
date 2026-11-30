/** Recovery helpers for stale locks and corrupt local state files.
 * Repair never deletes data: a corrupt file is renamed aside (quarantined)
 * and a stale lock is removed only after proving its owner is dead.
 * A live owner — or an owner that cannot be determined — still blocks.
 */
import {rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

// Conservative process-liveness check (same semantics as the task queue's
// worker guard): ESRCH means the process is gone; EPERM or any other error
// means it is alive or its state is uncertain, so treat it as alive.
// An invalid pid is uncertain, so it is also treated as alive (fail closed).
export function isProcessAlive(pid){
 if(!Number.isInteger(pid)||pid<=0)return true;
 try{process.kill(pid,0);return true;}
 catch(error){
  if(error&&error.code==='ESRCH')return false;
  return true;
 }
}

// Quarantine a corrupt state file by renaming it aside. The original bytes
// are preserved under a `.corrupt-<timestamp>-<random>` name for inspection;
// nothing is deleted. Returns the quarantine path, or null if the file was
// already gone.
export async function quarantineCorruptFile(file){
 const stamp=new Date().toISOString().replace(/[:.]/g,'-');
 const dest=file+'.corrupt-'+stamp+'-'+randomUUID().slice(0,8);
 try{
  await rename(file,dest);
 }catch(error){
  if(error.code==='ENOENT')return null;
  throw error;
 }
 process.stderr.write('OMH state: quarantined corrupt '+file+' to '+dest+'\n');
 return dest;
}
