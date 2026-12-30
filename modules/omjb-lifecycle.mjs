/**
 * Evidence MCP lifecycle: auto-start the installer-registered read-only
 * OMJB evidence server when OMH launches, watch its health, restart it
 * with bounded retries, and stop it cleanly with OMH.
 *
 * The client only ever spawns the registration the installer wrote into
 * the native evidence profile, and only when that registration is installer-managed
 * (a local server at plugins/omjb-mcp/server.mjs). It never enables
 * execution tools or provider calls: the server it starts exposes exactly
 * the five read-only evidence tools, and the client refuses to use a
 * server that offers anything else.
 */
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {readFile,writeFile,rename,rm,lstat,open,mkdir,rmdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadOwnerLease,prepareOwnerLease,ownerLeaseEnvironment,waitOwnerLeaseReady,recoverOwnerLease,releaseOwnerLease} from './omjb-owner-control.mjs';
import {homedir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {runAuthorizedEvidence} from './omjb-authorized.mjs';

export const EVIDENCE_TOOLS=['omjb_status','omjb_list_runs','omjb_run_summary','omjb_pending_reviews','omjb_compare_runs'];
export const EVIDENCE_NAME='OpenMind Jailbreak Lab';

export function evidenceConfigPath(env=process.env){
 const home=env.XDG_CONFIG_HOME||join(homedir(),'.config');
 return join(home,'openmind-harness','evidence.json');
}

// Native-profile transition. Do not create a fresh audit chain
// while the legacy history remains in place, even if native config exists.
async function assertNativeAuditTransition(configPath){
 if(resolve(configPath)!==resolve(evidenceConfigPath()))return;
 const legacy=join(dirname(dirname(configPath)),'opencode','omh-evidence-audit');
 try{await lstat(legacy);}catch(error){if(error.code==='ENOENT')return;throw error;}
 throw Error('Legacy evidence audit remains; complete offline migration before native activation');
}

// The profile identity recorded with a launched server. Both profiles
// launch the same program, so the command line cannot tell their servers
// apart; the owner id ties a server to the config that started it.
export function evidenceOwnerId(configPath){
 return createHash('sha256').update(resolve(configPath)).digest('hex').slice(0,32);
}

// The command-line marker a spawned server carries so its owner can be
// verified on the live process, not just in the pid file. A stale record
// can name a pid the OS later reused for another profile's server, and
// the pid file's owner id stays valid for the dead record; only a marker
// on the live process itself proves the process at that pid is ours.
// An environment variable would need a second, fragile read path
// (ps -E) on platforms without /proc, while the marker is visible
// through the command-line paths the identity check already reads.
export const EVIDENCE_OWNER_ARG='--omh-evidence-owner';

function isManaged(entry){
 return entry&&entry.type==='local'&&Array.isArray(entry.command)&&entry.command.length===2&&
  typeof entry.command[1]==='string'&&entry.command[1].endsWith(join('plugins','omjb-mcp','server.mjs'));
}

export async function readEvidenceRegistration(configPath=evidenceConfigPath()){
 await assertNativeAuditTransition(configPath);
 let config;
 try{config=JSON.parse(await readFile(configPath,'utf8'));}
 catch(error){if(error?.code==='ENOENT')return {entry:null,configPath,managed:false};throw error;}
 const entry=config?.mcp?.['omjb-evidence']??null;
 return {entry,configPath,managed:isManaged(entry)};
}

export async function setEvidenceEnabled(enabled,configPath=evidenceConfigPath()){
 const {entry,managed}=await readEvidenceRegistration(configPath);
 if(!entry)throw Error('No omjb-evidence registration; enable it with the installer first');
 if(!managed)throw Error('Existing omjb-evidence registration is not installer-managed; review it manually');
 const config=JSON.parse(await readFile(configPath,'utf8'));
 config.mcp['omjb-evidence']={...entry,enabled:enabled===true};
 const tmp=configPath+'.'+randomUUID()+'.tmp';
 await writeFile(tmp,JSON.stringify(config,null,2)+'\n',{mode:0o600});
 await rename(tmp,configPath);
 return config.mcp['omjb-evidence'];
}

export function disabledEvidenceStatus(){
 return {name:EVIDENCE_NAME,enabled:false,connected:false,state:'disabled',restarts:0,lastError:null,lastPingAt:null,tools:[...EVIDENCE_TOOLS],dbPath:null,pid:null};
}

// Pass only the process-launch settings and evidence configuration required
// by the bundled read-only server. Registration cannot override launch flags
// or supply arbitrary environment variables. Windows keys are case-insensitive.
const EVIDENCE_LAUNCH_ENV=['PATH','SYSTEMROOT','WINDIR','PATHEXT','TEMP','TMP','TMPDIR'];
export function evidenceChildEnvironment(parent=process.env,registration={},platform=process.platform){
 const lookup=(object,name)=>{
  if(!object||typeof object!=='object')return undefined;
  if(platform!=='win32')return Object.hasOwn(object,name)?object[name]:undefined;
  const key=Object.keys(object).find(key=>key.toUpperCase()===name);
  return key===undefined?undefined:object[key];
 };
 const result={};
 for(const name of EVIDENCE_LAUNCH_ENV){
  const value=lookup(parent,name);
  if(typeof value==='string')result[name]=value;
 }
 // The packaged runtime uses the Electron executable as Node.
 if(lookup(parent,'ELECTRON_RUN_AS_NODE')==='1')result.ELECTRON_RUN_AS_NODE='1';
 for(const name of ['OMJB_DB_PATH','OMJB_PYTHON']){
  const configured=lookup(registration,name);
  const value=configured===undefined?lookup(parent,name):configured;
  if(typeof value==='string')result[name]=value;
 }
 return result;
}

// Darwin identity is strictly read-only: no native helper or Node path sends a
// nonzero signal to a recorded PID. Older live own records cannot enroll safely.
async function macEvidenceIdentity(pid,executable,script,ownerId){
 const helper=fileURLToPath(new URL('./bin/omh-verify-owned-process',import.meta.url));
 try{return await new Promise(resolve=>execFile(helper,[String(pid),executable,script,EVIDENCE_OWNER_ARG+'='+ownerId],
  {timeout:3000,maxBuffer:256,env:{}},
  (error,stdout)=>resolve(!error&&!stdout?'owned':error?.code===1&&!stdout?'foreign':'blocked')));
 }catch{return 'blocked';}
}
// Old versions wrote either a decimal PID by itself or a PID plus the
// 32-lowercase-hex profile ID. Treat anything else as the owner's data.
const legacyConflict=()=>Error('Evidence PID record changed or is unrecognized; original data preserved');
async function readMacLegacyRecord(path,retain=false){
 let kept=false;
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=await file.stat({bigint:true});
  if(!s.isFile()||s.uid!==BigInt(process.getuid())||s.nlink!==1n||(s.mode&0o022n)||s.size<=0n||s.size>128n)throw legacyConflict();
  const buffer=Buffer.alloc(129),{bytesRead}=await file.read(buffer,0,buffer.length,0);
  const end=await file.stat({bigint:true});
  if(BigInt(bytesRead)!==s.size||s.size!==end.size||s.mtimeNs!==end.mtimeNs||s.ctimeNs!==end.ctimeNs)throw legacyConflict();
  const bytes=buffer.subarray(0,bytesRead),raw=bytes.toString('latin1');
  const m=/^([1-9][0-9]{0,9})(?:\n([0-9a-f]{32}))?\n?$/.exec(raw);
  if(!m||m[0]!==raw)throw legacyConflict();
  const pid=Number(m[1]);
  if(pid<=1||pid>0x7fffffff||pid===process.pid)throw legacyConflict();
  kept=retain;return {dev:s.dev,ino:s.ino,bytes,pid,file:kept?file:null};
 }finally{if(!kept)await file.close();}
}
const sameLegacy=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.bytes.equals(b.bytes);
export async function recoverMacLegacyRecord(path,mayRetire){
 const gate=path+'.legacy-recovery',captured=join(gate,'original');
 const parent=await lstat(dirname(path));
 if(!parent.isDirectory()||parent.uid!==process.getuid()||(parent.mode&0o022))throw legacyConflict();
 // A crashed migration or a capture that changed after validation blocks
 // a new launch even if the canonical path is temporarily empty.
 try{await lstat(gate);throw legacyConflict();}catch(e){if(e.code!=='ENOENT')throw e;}
 let original;
 try{original=await readMacLegacyRecord(path,true);}
 catch(e){
  if(e.code!=='ENOENT')throw e;
  try{await lstat(gate);throw legacyConflict();}catch(g){if(g.code!=='ENOENT')throw g;}
  return;
 }
 let locked=false,moved=false;
 try{
  await mkdir(gate,{mode:0o700});locked=true; // Exclusive for this migration; no takeover.
  if(await mayRetire(original.pid)!==true)throw legacyConflict();
  if(!sameLegacy(original,await readMacLegacyRecord(path)))throw legacyConflict();
  // POSIX offers no compare-and-unlink. Never unlink the reusable pathname.
  // Snapshot the actual directory entry into our exclusive private directory;
  // if it changed in the final rename window, preserve it and stop for review.
  await rename(path,captured);moved=true;
  if(!sameLegacy(original,await readMacLegacyRecord(captured)))throw legacyConflict();
  await rename(gate,path+'.legacy-archive-'+randomUUID());
  // Retain the superseded bytes (not an actionable PID file). This handles the
  // old format once; healthy current leases keep their normal cleanup path.
 }finally{
  try{if(locked&&!moved)await rmdir(gate);}finally{await original.file.close();}
 }
}
export class EvidenceMcpClient{
 constructor({configPath=evidenceConfigPath(),pidFile,maxRestarts=5,baseDelayMs=1000,maxDelayMs=16000,pingIntervalMs=30000,rpcTimeoutMs=5000,logger=console,bridgeFactory=null,auditCheckpointStore}={}){
  this.configPath=configPath;
  this.ownerId=evidenceOwnerId(configPath);
  this.pidFile=pidFile??join(dirname(configPath),'omh-evidence-mcp.pid');
  this.maxRestarts=maxRestarts;
  this.baseDelayMs=baseDelayMs;
  this.maxDelayMs=maxDelayMs;
  this.pingIntervalMs=pingIntervalMs;
  this.rpcTimeoutMs=rpcTimeoutMs;
  this.logger=logger;
  this.bridgeFactory=bridgeFactory;
  this.auditCheckpointStore=auditCheckpointStore;
  this.bridge=null;
  this.child=null;
  this.pending=new Map();
  this.state='disabled';
  this.enabled=false;
  this.connected=false;
  this.starting=false;
  this.startDone=null;
  this.stopDone=null;
  this.retryDone=null;
  this.killDone=null;
  this.restarts=0;
  this.failures=0;
  this.lastError=null;
  this.lastPingAt=null;
  this.tools=[...EVIDENCE_TOOLS];
  this.dbPath=null;
  this.pid=null;
  this.stopping=false;
  this.restartTimer=null;
  this.pingTimer=null;
  this.pingInFlight=null;
  this.entry=null;
  this.ownerLease=null;
  this.staleReapBlocked=false;
 }
 status(){
  return {name:EVIDENCE_NAME,enabled:this.enabled,connected:this.connected,state:this.state,
   restarts:this.restarts,lastError:this.lastError,lastPingAt:this.lastPingAt,
   tools:[...this.tools],dbPath:this.dbPath,pid:this.pid,auditReceiptRequired:this.auditCheckpointStore!==undefined,...(this.bridge?.revision?{bridgeRevision:this.bridge.revision}: {})};
 }
 async start(){
  if(this.stopDone)return this.stopDone;
  if(this.retryDone)return this.retryDone;
  return this.#beginStart();
 }
 #beginStart(){
  if(this.startDone)return this.startDone;
  const pending=this.#startInternal();
  this.startDone=pending;
  return pending.finally(()=>{if(this.startDone===pending)this.startDone=null;});
 }
 async #startInternal(){
  if(this.connected&&this.state==='connected'&&!this.killDone)return this.status();
  this.starting=true;
  try{
   this.stopping=false;
   if(this.killDone)await this.killDone;
   if(this.stopping)return this.status();
   const {entry,managed}=await readEvidenceRegistration(this.configPath);
   if(this.stopping)return this.status();
   this.entry=entry;
   if(!entry||entry.enabled!==true){this.enabled=false;this.state='disabled';this.dbPath=managed?entry.environment?.OMJB_DB_PATH??null:null;return this.status();}
   if(!managed){this.enabled=true;this.state='failed';this.lastError='Existing omjb-evidence registration is not installer-managed; review it manually';return this.status();}
   this.enabled=true;
   this.dbPath=entry.environment?.OMJB_DB_PATH??null;
   this.state='starting';
   try{
    await this.#reapStale();
    if(this.stopping)return this.status();
    await this.#spawn();
    if(this.stopping)return this.status();
    await this.#initialize();
    if(this.stopping)return this.status();
    this.connected=true;
    this.state='connected';
    this.lastError=null;
    this.#startHeartbeat();
   }catch(error){
    this.lastError=error.message;
    await this.#killChild();
    this.#scheduleRestart();
   }
   return this.status();
  }finally{this.starting=false;}
 }
 // Trusted host only: this is not a model-facing tool. Keep the existing
 // process lifecycle and dispatch through its one connected child.
 async callEvidence(name,args,{authorize,signal}={}){
  const child=this.child;
  if(!child||!this.connected||this.stopping)throw Object.assign(new Error('Evidence MCP unavailable'),{code:'EVIDENCE_UNAVAILABLE'});
  return runAuthorizedEvidence({configPath:this.configPath,database:this.dbPath,name,args,authorize,auditCheckpointStore:this.auditCheckpointStore,
   dispatch:async(tool,snapshot)=>{
    const {entry,managed}=await readEvidenceRegistration(this.configPath);
    if(!managed||entry?.enabled!==true||JSON.stringify(entry.command)!==JSON.stringify(this.entry?.command)||entry.environment?.OMJB_DB_PATH!==this.dbPath||this.child!==child||!this.connected||this.stopping)
     throw Object.assign(new Error('Evidence MCP unavailable'),{code:'EVIDENCE_UNAVAILABLE'});
    if(signal?.aborted)throw Object.assign(new Error('Evidence MCP request cancelled'),{code:'EVIDENCE_CANCELLED'});
    if(!this.bridge)throw Object.assign(new Error('Evidence MCP unavailable'),{code:'EVIDENCE_UNAVAILABLE'});
    return this.bridge.call(tool,snapshot,{signal,timeout:this.rpcTimeoutMs});
   }});
 }
 async retry(){
  if(this.stopDone)return this.stopDone;
  if(this.retryDone)return this.retryDone;
  const pending=this.#retryInternal();
  this.retryDone=pending;
  return pending.finally(()=>{if(this.retryDone===pending)this.retryDone=null;});
 }
 async #retryInternal(){
  this.stopping=false;
  if(this.startDone)await this.startDone.catch(()=>{});
  if(this.stopping)return this.status();
  this.restarts=0;
  this.failures=0;
  this.lastError=null;
  if(this.restartTimer){clearTimeout(this.restartTimer);this.restartTimer=null;}
  await this.#killChild();
  if(this.stopping)return this.status();
  this.connected=false;
  // Clear the state before re-starting: start() refuses to run while the
  // state still reads 'connected', which would leave the client stranded
  // with no server and no restart scheduled.
  this.state='stopped';
  return this.#beginStart();
 }
 async stop(){
  if(this.stopDone)return this.stopDone;
  const pending=this.#stopInternal();
  this.stopDone=pending;
  return pending.finally(()=>{if(this.stopDone===pending)this.stopDone=null;});
 }
 async #stopInternal(){
  this.stopping=true;
  if(this.restartTimer){clearTimeout(this.restartTimer);this.restartTimer=null;}
  if(this.pingTimer){clearInterval(this.pingTimer);this.pingTimer=null;}
  // A start, retry or heartbeat cleanup may already be preparing a child
  // or its ownership records. Join these before publishing a stop receipt.
  if(this.startDone)await this.startDone.catch(()=>{});
  if(this.retryDone)await this.retryDone.catch(()=>{});
  await this.#killChild();
  this.connected=false;
  if(process.platform==='darwin'){
   // An interrupted launch or stale recovery may not have classified the
   // remaining disk state. Never acknowledge shutdown on an unresolved
   // reservation or old record (even with no current ChildProcess).
   for(const path of [this.pidFile,this.pidFile+'.control',this.pidFile+'.legacy-recovery']){
    try{await lstat(path);this.staleReapBlocked=true;}
    catch(error){if(error.code!=='ENOENT')this.staleReapBlocked=true;}
   }
   if(this.staleReapBlocked)this.lastError='Could not verify or stop the recorded evidence server; retry or close the previous instance';
  }
  // Darwin stop never deletes an unverified record; the exact own-child
  // cleanup or cooperative recovery removes its records after proven exit.
  if(process.platform!=='darwin')await rm(this.pidFile,{force:true}).catch(()=>{});
  // Report the preference as it stands now, not as it was at startup:
  // a disable flips the config before stopping, so the state reads
  // 'disabled'; a plain OMH shutdown leaves it enabled and reads 'stopped'.
  const {entry}=await readEvidenceRegistration(this.configPath).catch(()=>({entry:null}));
  this.enabled=entry?.enabled===true;
  this.state=process.platform==='darwin'&&this.staleReapBlocked?'failed':this.enabled?'stopped':'disabled';
  return this.status();
 }
 async #reapStale(){
  // A previous OMH run may have left a server behind (for example after a
  // SIGKILL, which no handler can catch). Never start a second copy: stop
  // the survivor first, but only when it is positively our own server.
  if(process.platform==='darwin'){
   try{
    const lease=await loadOwnerLease(this.pidFile,this.ownerId);
    if(lease){
     const [executable,script]=this.entry.command;
     await recoverOwnerLease(lease,{identity:pid=>macEvidenceIdentity(pid,executable,script,this.ownerId)});
     await releaseOwnerLease(lease);
     this.ownerLease=null;this.staleReapBlocked=false;return;
    }
   }catch{this.#blockMacStale();}
  }
  if(process.platform==='darwin'){
   try{
    await recoverMacLegacyRecord(this.pidFile,async pid=>{
     try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return true;throw error;}
     const [executable,script]=this.entry.command;
     // Do not signal or assume ownership of an uncooperative legacy process.
     return await macEvidenceIdentity(pid,executable,script,this.ownerId)==='foreign';
    });
    this.staleReapBlocked=false;return;
   }catch{this.#blockMacStale();}
  }
  let raw;
  try{raw=await readFile(this.pidFile,'utf8');}catch{return;}
  const [pidText,ownerId]=raw.trim().split('\n');
  const pid=Number(pidText);
  if(!Number.isInteger(pid)||pid<=0||pid===process.pid){await rm(this.pidFile,{force:true}).catch(()=>{});return;}
  // The pid file is the only record tying a server to this profile. Both
  // profiles launch the same program, so the command line cannot tell them
  // apart: the owner id recorded at spawn is the first proof. If it is
  // missing or belongs to another profile, ownership cannot be verified —
  // leave the process running and start our own server instead.
  if(ownerId!==this.ownerId){
   this.logger?.error?.('OMJB evidence MCP: stale pid file does not belong to this profile; leaving the process alone');
   await rm(this.pidFile,{force:true}).catch(()=>{});
   return;
  }
  let alive=false;
  try{process.kill(pid,0);alive=true;}catch{alive=false;}
  if(!alive){await rm(this.pidFile,{force:true}).catch(()=>{});return;}
  // A matching owner id in the file is not enough on its own: the record
  // may be stale and the OS may have reused the pid for another profile's
  // server, which also matches the expected command line. The live process
  // must carry this profile's marker before any signal goes out.
  if(!await this.#isOurServer(pid,this.ownerId)){
   this.logger?.error?.('OMJB evidence MCP: stale pid file points at an unidentified process; leaving it alone');
   await rm(this.pidFile,{force:true}).catch(()=>{});
   return;
  }
  try{process.kill(pid,'SIGTERM');}catch{}
  const deadline=Date.now()+3000;
  while(Date.now()<deadline){
   try{process.kill(pid,0);}catch{break;}
   await new Promise(r=>setTimeout(r,50));
  }
  // The original process may have exited during the grace period.
  if(await this.#isOurServer(pid,this.ownerId)){
   try{process.kill(pid,'SIGKILL');}catch{}
  }
  await new Promise(r=>setTimeout(r,100));
  await rm(this.pidFile,{force:true}).catch(()=>{});
 }
 #blockMacStale(){
  this.staleReapBlocked=true;
  throw Error('Could not verify or stop the recorded evidence server; retry or close the previous instance');
 }
 async #isOurServer(pid,ownerId){
  // Ownership is verified on the live process, not just in the pid file:
  // the spawned server carries this profile's owner id as a command-line
  // marker, so a reused pid belonging to another profile's server fails
  // the check even when the pid file's owner id matches. A missing or
  // unreadable marker fails closed: the process is left running.
  const [executable,script]=this.entry.command;
  const marker=`${EVIDENCE_OWNER_ARG}=${ownerId}`;
  if(process.platform==='linux'){
   try{
    const cmdline=await readFile(`/proc/${pid}/cmdline`,'utf8');
    const args=cmdline.split('\0').filter(Boolean);
    return args[0]===executable&&args[1]===script&&args.includes(marker);
   }catch{return false;}
  }
  // ps flattens argv. With whitespace in either expected argument its
  // output cannot distinguish the registered command from extra arguments.
  if(/\s/.test(executable)||/\s/.test(script))return false;
  try{
   const stdout=await new Promise((resolve,reject)=>{
    execFile('ps',['-ww','-o','args=','-p',String(pid)],{timeout:3000},(error,stdout)=>error?reject(error):resolve(stdout));
   });
   const args=stdout.replace(/\r?\n$/,'').split(/\s+/).filter(Boolean);
   return args[0]===executable&&args[1]===script&&args.includes(marker);
  }catch{return false;}
 }
 async #spawn(){
  const [node,entry]=this.entry.command;
  // Carry this profile's owner id on the live process itself, so a later
  // start can verify ownership from the process before signalling it.
  const env=evidenceChildEnvironment(process.env,this.entry.environment);
  if(process.platform==='darwin'){
   try{this.ownerLease=await prepareOwnerLease(this.pidFile,this.ownerId);Object.assign(env,ownerLeaseEnvironment(this.ownerLease));}
   catch{this.#blockMacStale();}
  }
  if(this.stopping){
   if(process.platform==='darwin'&&this.ownerLease){
    try{await releaseOwnerLease(this.ownerLease);this.ownerLease=null;}
    catch{this.#blockMacStale();}
   }
   return;
  }
  const child=spawn(node,[entry,`${EVIDENCE_OWNER_ARG}=${this.ownerId}`],{stdio:['pipe','pipe','pipe'],env,windowsHide:true});
  this.child=child;
  const launched=once(child,'spawn');
  // Install error/exit observers before any asynchronous telemetry write.
  child.stderr.on('data',chunk=>this.logger?.error?.('OMJB evidence MCP:',String(chunk).trim()));
  child.on('error',error=>{
   if(this.stopping||this.child!==child)return;
   this.lastError=error.message;
   this.#cleanupChild();
   if(!this.starting)this.#scheduleRestart();
  });
  child.on('exit',()=>{
   if(this.stopping||this.child!==child)return;
   const wasConnected=this.connected;
   this.connected=false;
   this.#cleanupChild();
   if(wasConnected)this.logger?.error?.('OMJB evidence MCP exited unexpectedly; scheduling a bounded restart');
   if(!this.starting)this.#scheduleRestart();
  });
  await launched;
  if(child!==this.child)throw Error('Evidence MCP disconnected');
  this.pid=child.pid??null;
  if(this.pid!==null){
   const body=`${this.pid}\n${this.ownerId}\n`;
   if(process.platform==='darwin'){
    try{await writeFile(this.pidFile,body,{mode:0o600,flag:'wx'});}catch{this.#blockMacStale();}
   }else await writeFile(this.pidFile,body,{mode:0o600}).catch(()=>{});
  }
  if(process.platform==='darwin'){
   const ready=await waitOwnerLeaseReady(this.ownerLease);
   if(ready.pid!==this.pid||!this.child)this.#blockMacStale();
  }
 }
 async #initialize(){
  const child=this.child;
  if(!child)throw Error('Evidence MCP disconnected');
  const factory=this.bridgeFactory??(await import(new URL('./omjb-portable-transport.mjs',import.meta.url).href)).connectPortableEvidence;
  if(child!==this.child||this.stopping)throw Error('Evidence MCP disconnected');
  const pending=new Map();
  const bridge=await factory(child,{timeout:this.rpcTimeoutMs,allowed:EVIDENCE_TOOLS,pending});
  if(child!==this.child||this.stopping){await bridge.close();throw Error('Evidence MCP disconnected');}
  this.bridge=bridge;
  this.pending=pending;
  this.tools=[...bridge.tools];
 }
 #startHeartbeat(){
  if(this.pingTimer)clearInterval(this.pingTimer);
  const child=this.child;
  const bridge=this.bridge;
  this.lastPingAt=null;
  this.pingTimer=setInterval(async()=>{
   // A late ping belongs only to the process that issued it. Neither a
   // rejection nor a success may change a replacement connection.
   if(this.stopping||this.child!==child||this.pingInFlight===child)return;
   this.pingInFlight=child;
   try{
    await bridge.ping(this.rpcTimeoutMs);
    if(this.stopping||this.child!==child)return;
    this.lastPingAt=new Date().toISOString();
    this.failures=0;
   }catch(error){
    if(this.stopping||this.child!==child)return;
    this.lastError=error.message;
    this.connected=false;
    await this.#killChild();
    if(!this.child&&!this.starting)this.#scheduleRestart();
   }finally{
    if(this.pingInFlight===child)this.pingInFlight=null;
   }
  },this.pingIntervalMs);
  this.pingTimer.unref?.();
 }
 #scheduleRestart(){
  if(this.stopping)return;
  if(this.pingTimer){clearInterval(this.pingTimer);this.pingTimer=null;}
  // A restart is already scheduled for this outage (for example from a
  // second timed-out ping or from the child exit handler): do not count
  // the same outage twice or schedule a duplicate restart.
  if(this.restartTimer)return;
  if(this.failures>=this.maxRestarts){
   this.state='failed';
   this.lastError=this.lastError||'Evidence MCP restart limit reached';
   return;
  }
  this.state='reconnecting';
  const delay=Math.min(this.baseDelayMs*(2**this.failures),this.maxDelayMs);
  this.failures++;
  this.restarts++;
  this.restartTimer=setTimeout(()=>{this.restartTimer=null;this.start().catch(error=>{this.lastError=error.message;});},delay);
  this.restartTimer.unref?.();
 }
 #cleanupChild(){
  if(this.bridge){void this.bridge.close().catch(()=>{});this.bridge=null;}
  // The observers check child identity; retain the error listener so a
  // retired ChildProcess cannot raise an unhandled late error.
  this.child=null;
  this.pid=null;
  this.pending=new Map();
 }
 #killChild(){
  if(this.killDone)return this.killDone;
  const pending=this.#killChildInternal();
  this.killDone=pending;
  return pending.finally(()=>{if(this.killDone===pending)this.killDone=null;});
 }
 async #killChildInternal(){
  const child=this.child;
  if(!child)return;
  this.#cleanupChild();
  if(process.platform==='darwin'){
   // The actual ChildProcess exit event is proof for our own direct child.
   // Ask it to close stdin first; use only the private cooperative lease if
   // it is slow. A stuck or inaccessible service preserves its reservation.
   const lease=this.ownerLease;
   const done=()=>child.exitCode!==null||child.signalCode!==null;
   if(!done()){
    const exited=new Promise(resolve=>child.once('exit',resolve));
    try{child.stdin.end();}catch{}
    await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,1500))]);
    if(!done()&&lease){
     try{const [executable,script]=this.entry.command;await recoverOwnerLease(lease,{identity:pid=>macEvidenceIdentity(pid,executable,script,this.ownerId)});}catch{}
     if(!done())await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,500))]);
    }
   }
   if(done()&&lease){
    try{await releaseOwnerLease(lease,{knownPid:child.pid});this.ownerLease=null;this.staleReapBlocked=false;return;}catch{}
   }
   this.staleReapBlocked=true;this.lastError='Could not verify or stop the recorded evidence server; retry or close the previous instance';return;
  }
  if(child.exitCode!==null||child.signalCode!==null)return;
  const exited=new Promise(resolve=>child.once('exit',resolve));
  try{child.stdin.end();}catch{}
  child.kill();
  const timeout=new Promise(resolve=>setTimeout(resolve,3000));
  await Promise.race([exited,timeout]);
  if(child.exitCode===null&&child.signalCode===null){
   child.kill('SIGKILL');
   await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,2000))]);
  }
 }
}
