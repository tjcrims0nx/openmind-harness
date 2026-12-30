/** Private POSIX evidence-service lifecycle lease. No socket, command, or PID
 * signal: the exact enrolled child recognizes its own authenticated stop file,
 * drains its own read-only service, and exits voluntarily. A corrupt/unknown
 * lease is a conflict, not permission to launch another process. */
import {constants} from 'node:fs';
import {lstat,mkdir,open,readdir,unlink,rmdir,rename} from 'node:fs/promises';
import {dirname,isAbsolute,join} from 'node:path';
import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const LIMIT=1024, NAMES=['ready.json','stop.json','closed.json','instance.json'];
const hex=(value,n)=>typeof value==='string'&&value.length===n&&/^[a-f0-9]+$/.test(value);
const conflict=()=>Error('Evidence service ownership is indeterminate; close the previous instance before retrying');
const exact=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...names].sort().join(',');
function uid(){if(typeof process.getuid!=='function'||process.getuid()!==process.geteuid()||process.getuid()===0)throw conflict();return process.getuid();}
async function privateDir(path,strict=true){
 const s=await lstat(path);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid()||(s.mode&(strict?0o077:0o022)))throw conflict();
}
async function readPrivate(path,absent=false){
 let file;
 try{file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
 catch(error){if(absent&&error.code==='ENOENT')return null;throw conflict();}
 try{
  const st=await file.stat();
  if(!st.isFile()||st.uid!==uid()||st.nlink!==1||(st.mode&0o077)||!st.size||st.size>LIMIT)throw conflict();
  const b=Buffer.alloc(LIMIT+1);const {bytesRead}=await file.read(b,0,b.length,0);
  if(bytesRead!==st.size||bytesRead>LIMIT||(await file.stat()).size!==st.size)throw conflict();
  try{return JSON.parse(b.subarray(0,bytesRead).toString('utf8'));}catch{throw conflict();}finally{b.fill(0);}
 }finally{await file.close();}
}
async function writePrivate(path,body){
 const data=JSON.stringify(body);
 if(Buffer.byteLength(data)>LIMIT)throw conflict();
 let file;
 try{file=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}
 catch(error){if(error.code==='EEXIST')return false;throw conflict();}
 try{await file.writeFile(data);await file.sync();return true;}finally{await file.close();}
}
export const leasePath=pidFile=>pidFile+'.control';
async function loadAt(dir,owner,instance){
 if(!isAbsolute(dir)||!dir.endsWith('.control')||!hex(owner,32))throw conflict();
 await privateDir(dirname(dir),false);await privateDir(dir);
 const raw=await readPrivate(join(dir,'instance.json'));
 if(!exact(raw,['version','owner','id','key'])||raw.version!==1||raw.owner!==owner||!hex(raw.id,32)||!hex(raw.key,64)||(instance!==undefined&&instance!==raw.id))throw conflict();
 return {dir,owner,id:raw.id,key:raw.key};
}
export async function loadOwnerLease(pidFile,owner){
 const dir=leasePath(pidFile);
 try{await lstat(dir);}catch(error){if(error.code==='ENOENT')return null;throw conflict();}
 return loadAt(dir,owner);
}
export async function prepareOwnerLease(pidFile,owner){
 const dir=leasePath(pidFile);
 if(!isAbsolute(dir)||!hex(owner,32))throw conflict();
 await privateDir(dirname(dir),false);
 // The fixed directory is the exclusive launch reservation. If this process
 // dies before the child publishes readiness, the next launch fails closed.
 try{await mkdir(dir,{mode:0o700});}catch{throw conflict();}
 const body={version:1,owner,id:randomBytes(16).toString('hex'),key:randomBytes(32).toString('hex')};
 if(!await writePrivate(join(dir,'instance.json'),body))throw conflict();
 return loadAt(dir,owner,body.id);
}
export const ownerLeaseEnvironment=lease=>({OMH_EVIDENCE_OWNER_CONTROL_DIR:lease.dir,OMH_EVIDENCE_OWNER_CONTROL_ID:lease.id});
const signature=(lease,kind,pid,challenge)=>createHmac('sha256',Buffer.from(lease.key,'hex')).update(JSON.stringify([1,lease.owner,lease.id,kind,pid,challenge])).digest('hex');
const proof=(lease,kind,pid,challenge='')=>({version:1,id:lease.id,kind,pid,challenge,mac:signature(lease,kind,pid,challenge)});
function validProof(lease,body,kind,pid){
 if(!exact(body,['version','id','kind','pid','challenge','mac'])||body.version!==1||body.id!==lease.id||body.kind!==kind||!Number.isSafeInteger(body.pid)||body.pid<=1||body.pid>0x7fffffff||(pid!==undefined&&body.pid!==pid)||!hex(body.mac,64)||!(kind==='stop'?hex(body.challenge,32):body.challenge===''))return false;
 return timingSafeEqual(Buffer.from(body.mac,'hex'),Buffer.from(signature(lease,kind,body.pid,body.challenge),'hex'));
}
async function readProof(lease,file,kind,pid){
 const body=await readPrivate(join(lease.dir,file),true);
 if(body!==null&&!validProof(lease,body,kind,pid))throw conflict();
 return body;
}
export async function ownerLeaseReady(lease){return readProof(lease,'ready.json','ready');}
export async function waitOwnerLeaseReady(lease,timeout=2000){
 const end=Date.now()+timeout;
 while(Date.now()<end){try{const r=await ownerLeaseReady(lease);if(r)return r;}catch{}await delay(50);}
 throw conflict();
}
// This is a read-only existence query. Never pass any nonzero signal to an
// externally recorded numeric PID. EPERM/unknown cannot justify replacement.
function pidAbsent(pid){try{process.kill(pid,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw conflict();}}
export async function recoverOwnerLease(lease,{readyTimeout=2000,exitTimeout=6000,identity}={}){
 const ready=await waitOwnerLeaseReady(lease,readyTimeout), pid=ready.pid;
 if(pid===process.pid)throw conflict();
 if(pidAbsent(pid))return;
 let closed=await readProof(lease,'closed.json','closed',pid);
 if(!closed){
  let request=await readProof(lease,'stop.json','stop',pid);
  if(!request){
   const body=proof(lease,'stop',pid,randomBytes(16).toString('hex'));
   if(!await writePrivate(join(lease.dir,'stop.json'),body))request=await readProof(lease,'stop.json','stop',pid);
   else request=body;
   if(!request)throw conflict();
  }
 }
 const end=Date.now()+exitTimeout;
 while(Date.now()<end){
  if(pidAbsent(pid))return;
  closed=await readProof(lease,'closed.json','closed',pid).catch(()=>null);
  // A verified closed receipt means the exact service has drained and closed.
  // A read-only native non-match can then distinguish a recycled PID; it can
  // never cause a signal, and no receipt means no such shortcut is permitted.
  if(closed&&identity&&await identity(pid)==='foreign')return;
  await delay(50);
 }
 throw conflict();
}
async function removeExactTelemetry(lease,knownPid){
 const path=lease.dir.slice(0,-'.control'.length);
 let file;
 try{file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
 catch(error){if(error.code==='ENOENT')return;throw conflict();}
 try{
  const st=await file.stat();
  if(!st.isFile()||st.uid!==uid()||st.nlink!==1||(st.mode&0o022)||!st.size||st.size>128)throw conflict();
  const ready=await ownerLeaseReady(lease),pid=ready?.pid??knownPid;
  if(!Number.isSafeInteger(pid)||pid<=1||pid>0x7fffffff||(knownPid!==undefined&&ready&&knownPid!==ready.pid))throw conflict();
  const expected=Buffer.from(`${pid}\n${lease.owner}\n`),buf=Buffer.alloc(129);
  const {bytesRead}=await file.read(buf,0,buf.length,0);
  if(bytesRead!==st.size||bytesRead!==expected.length||!buf.subarray(0,bytesRead).equals(expected)||(await file.stat()).size!==st.size)throw conflict();
  const current=await lstat(path);
  if(current.dev!==st.dev||current.ino!==st.ino||current.isSymbolicLink())throw conflict();
  // The active instance lock excludes another legitimate launcher. Never
  // follow a link, or remove a telemetry record that is not this exact lease.
  await unlink(path);
 }finally{await file.close();}
}
export async function releaseOwnerLease(lease,{knownPid}={}){
 // Serialize cleanup on this exact instance, then atomically retire its
 // reservation. Never delete through the reusable active pathname after it
 // has been released; a different launcher can concurrently create a lease.
 const lock='cleanup-'+lease.id+'.json',lockPath=join(lease.dir,lock);
 try{await loadAt(lease.dir,lease.owner,lease.id);}catch{throw conflict();}
 if(!await writePrivate(lockPath,{id:lease.id}))throw conflict();
 let retired=false;
 const tomb=lease.dir+'.retired-'+lease.id+'-'+randomBytes(8).toString('hex');
 try{
  const current=await loadAt(lease.dir,lease.owner,lease.id);
  if(current.key!==lease.key)throw conflict();
  const names=await readdir(lease.dir);
  if(names.some(name=>!NAMES.includes(name)&&name!==lock))throw conflict();
  // Remove matching telemetry only while the launch reservation is ours.
  await removeExactTelemetry(lease,knownPid);
  try{await lstat(tomb);throw conflict();}catch(error){if(error.code!=='ENOENT')throw error;}
  await rename(lease.dir,tomb);retired=true;
  for(const name of [...NAMES,lock]){try{await unlink(join(tomb,name));}catch(error){if(error.code!=='ENOENT')throw conflict();}}
  await rmdir(tomb);
 }finally{
  // A failed pre-retirement cleanup keeps the active reservation and permits
  // a later retry. The lock name is unique to the old instance.
  if(!retired)await unlink(lockPath).catch(()=>{});
 }
}
// Child side. There is no arbitrary RPC or command parser. The stop record is
// meaningful only for this exact secret, owner, instance ID and live PID. The
// caller supplies service-local drain; an authenticated receipt follows it.
export async function attachOwnerLease({dir,id,owner,drain,onExit}){
 if(typeof drain!=='function'||typeof onExit!=='function'||!hex(id,32))throw conflict();
 const lease=await loadAt(dir,owner,id),pid=process.pid;
 if(!await writePrivate(join(dir,'ready.json'),proof(lease,'ready',pid)))throw conflict();
 let finishing=null,busy=false;
 const finish=()=>{
  if(finishing)return finishing;
  clearInterval(timer);
  finishing=(async()=>{await drain();if(!await writePrivate(join(dir,'closed.json'),proof(lease,'closed',pid)))throw conflict();await onExit();})();
  return finishing;
 };
 const timer=setInterval(async()=>{
  if(busy||finishing)return;busy=true;
  try{const body=await readProof(lease,'stop.json','stop',pid);if(body)await finish();}
  catch{/* No malformed or unauthenticated file can stop the service. */}
  finally{busy=false;}
 },100);
 timer.unref();
 return {finish};
}
