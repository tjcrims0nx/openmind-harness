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
import {runOwnershipProbe} from './owned-process-probe.mjs';
import {readFile,writeFile,rename,rm,lstat} from 'node:fs/promises';
import {join,resolve,dirname,win32} from 'node:path';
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

// Windows has no POSIX ps argv interface. Compare the exact command line shapes
// emitted by the registered three-argument spawn: optionally quoted non-space
// paths, obligatorily quoted paths with whitespace, and the exact owner marker.
// Never split a flattened or ambiguous string. Reject ambiguous path syntax.
const winAbsoluteFile=value=>typeof value==='string'&&/^[A-Za-z]:[\\/]/.test(value)&&
 !/[\x00-\x1f\x7f"]/.test(value)&&!/[\\/]$/.test(value);
export function windowsEvidenceReapSpec(pid,executable,script,ownerId,systemRoot){
 if(!Number.isSafeInteger(pid)||pid<=0||pid>0x7fffffff||pid===process.pid||
    !winAbsoluteFile(executable)||!winAbsoluteFile(script)||!winAbsoluteFile(systemRoot)||
    !win32.normalize(script).toLowerCase().endsWith('\\plugins\\omjb-mcp\\server.mjs')||
    typeof ownerId!=='string'||!/^[a-f0-9]{32}$/.test(ownerId))return null;
 const forms=value=>/\s/.test(value)?['"'+value+'"']:[value,'"'+value+'"'];
 const marker=EVIDENCE_OWNER_ARG+'='+ownerId;
 const commandLines=[];
 for(const exe of forms(executable))for(const arg of forms(script))for(const own of forms(marker))
  commandLines.push(exe+' '+arg+' '+own);
 const powershell=win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 return {powershell,env:{
  SystemRoot:systemRoot,WINDIR:systemRoot,
  PATH:win32.join(systemRoot,'System32')+';'+win32.dirname(powershell),
  PSModulePath:win32.join(win32.dirname(powershell),'Modules'),
  OMH_REAP_PID:String(pid),OMH_REAP_EXE:win32.normalize(executable),
  // Unit separator is forbidden in both paths and the fixed-format marker.
  // Frame complete expected strings only. Never tokenize the observed argv.
  OMH_REAP_COMMANDLINES:commandLines.join('\x1f')
 }};
}

// Process.Handle retains the specific Windows process object, so its PID cannot
// be recycled while we inspect its command line and act on that same handle.
// Fetch exactly the class instance keyed by the recorded PID, rather than
// enumerating Win32_Process through Get-CimInstance. A slow/inaccessible WMI
// provider still fails closed at the unchanged outer helper deadline.
// Verify image/argv and owner SID, then wait for the exact held process's exit.
// No credentials or command lines in logs.
const WINDOWS_REAP_SCRIPT=String.raw`
$ErrorActionPreference = 'Stop'
$target = $null
$row = $null
$owner = $null
try {
 [Console]::Error.WriteLine('omh-owner:open')
 $targetId = [int]$env:OMH_REAP_PID
 if ($targetId -le 0 -or $targetId -eq $PID) { 'blocked'; return }
 try { $target = [System.Diagnostics.Process]::GetProcessById($targetId) }
 catch [System.ArgumentException] { 'gone'; return }
 $held = $target.Handle
 if ($target.HasExited) { 'gone'; return }
 [Console]::Error.WriteLine('omh-owner:query-assembly')
 # Windows PowerShell already uses System.Management. Require the type
 # directly and fail closed if unavailable, without invoking Add-Type.
 $null = [System.Management.ObjectGetOptions]
 [Console]::Error.WriteLine('omh-owner:query-options')
 $key = $targetId.ToString([System.Globalization.CultureInfo]::InvariantCulture)
 $getOptions = [System.Management.ObjectGetOptions]::new()
 $getOptions.Timeout = [TimeSpan]::FromSeconds(3)
 [Console]::Error.WriteLine('omh-owner:query-construct')
 $row = [System.Management.ManagementObject]::new(('\\.\root\cimv2:Win32_Process.Handle="'+$key+'"'),$getOptions)
 [Console]::Error.WriteLine('omh-owner:query-get')
 $row.Get()
 if ($target.HasExited) { 'gone'; return }
 [Console]::Error.WriteLine('omh-owner:query-validate')
 $image = $row.GetPropertyValue('ExecutablePath')
 $commandLine = $row.GetPropertyValue('CommandLine')
 if ($row.GetPropertyValue('ProcessId') -ne $targetId -or $row.GetPropertyValue('Handle') -cne $key -or
     [string]::IsNullOrEmpty($image) -or [string]::IsNullOrEmpty($commandLine)) { 'blocked'; return }
 if (-not [string]::Equals($image,$env:OMH_REAP_EXE,[System.StringComparison]::OrdinalIgnoreCase)) { 'foreign'; return }
 [Console]::Error.WriteLine('omh-owner:argv')
 # Avoid loading a utility cmdlet in this bounded, minimal-environment probe.
 $expected = $env:OMH_REAP_COMMANDLINES.Split([char]31)
 if ($expected.Length -ne 2 -and $expected.Length -ne 4 -and $expected.Length -ne 8) { 'blocked'; return }
 $match = $false
 foreach ($shape in $expected) {
  if ([string]::Equals($commandLine,$shape,[System.StringComparison]::Ordinal)) { $match = $true; break }
 }
 if (-not $match) { 'foreign'; return }
 [Console]::Error.WriteLine('omh-owner:owner')
 $methodOptions = [System.Management.InvokeMethodOptions]::new()
 $methodOptions.Timeout = [TimeSpan]::FromSeconds(3)
 $owner = $row.InvokeMethod('GetOwnerSid',$null,$methodOptions)
 if ($null -eq $owner -or $owner.GetPropertyValue('ReturnValue') -ne 0) { 'blocked'; return }
 $sid = $owner.GetPropertyValue('Sid')
 if ([string]::IsNullOrEmpty($sid)) { 'blocked'; return }
 $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
 try { $sameOwner = [string]::Equals($sid,$identity.User.Value,[System.StringComparison]::Ordinal) }
 finally { $identity.Dispose() }
 if (-not $sameOwner) { 'foreign'; return }
 if ($target.HasExited) { 'gone'; return }
 [Console]::Error.WriteLine('omh-owner:stop')
 try { $target.Kill() } catch { if (-not $target.HasExited) { 'blocked'; return } }
 if ($target.WaitForExit(3000)) { 'stopped'; return }
 'blocked'
} catch { 'blocked' }
finally {
 if ($null -ne $owner) { $owner.Dispose() }
 if ($null -ne $row) { $row.Dispose() }
 if ($null -ne $target) { $target.Dispose() }
}
`;
async function reapWindowsEvidenceServer(pid,executable,script,ownerId){
 const spec=windowsEvidenceReapSpec(pid,executable,script,ownerId,process.env.SystemRoot??process.env.SYSTEMROOT);
 if(!spec)return {state:'blocked',reason:'invalid-record'};
 return runOwnershipProbe(spec.powershell,
  ['-NoLogo','-NoProfile','-NonInteractive','-Command',WINDOWS_REAP_SCRIPT],spec.env);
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
  this.staleReapBlocked=false;
 }
 status(){
  return {name:EVIDENCE_NAME,enabled:this.enabled,connected:this.connected,state:this.state,
   restarts:this.restarts,lastError:this.lastError,lastPingAt:this.lastPingAt,
   tools:[...this.tools],dbPath:this.dbPath,pid:this.pid,auditReceiptRequired:this.auditCheckpointStore!==undefined,...(this.bridge?.revision?{bridgeRevision:this.bridge.revision}: {})};
 }
 async start(){
  if(this.starting||this.state==='connected')return this.status();
  this.starting=true;
  let finishStart;
  this.startDone=new Promise(resolve=>{finishStart=resolve;});
  try{
   this.stopping=false;
   const {entry,managed}=await readEvidenceRegistration(this.configPath);
   if(this.stopping){
    // No ownership decision was made for an existing record. Leave it alone.
    if(process.platform==='win32')this.staleReapBlocked=true;
    return this.status();
   }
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
    if(this.stopping){await this.#killChild();this.connected=false;this.state='stopped';return this.status();}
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
  }finally{this.starting=false;this.startDone=null;finishStart();}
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
  this.restarts=0;
  this.failures=0;
  this.lastError=null;
  if(this.restartTimer){clearTimeout(this.restartTimer);this.restartTimer=null;}
  if(this.child)await this.#killChild();
  this.connected=false;
  // Clear the state before re-starting: start() refuses to run while the
  // state still reads 'connected', which would leave the client stranded
  // with no server and no restart scheduled.
  this.state='stopped';
  return this.start();
 }
 async stop(){
  this.stopping=true;
  if(this.restartTimer){clearTimeout(this.restartTimer);this.restartTimer=null;}
  if(this.pingTimer){clearInterval(this.pingTimer);this.pingTimer=null;}
  // A retry may already be inspecting a stale record or creating its child.
  // Do not report stopped while a pending start can still publish a child.
  if(this.startDone)await this.startDone;
  if(this.child)await this.#killChild();
  this.connected=false;
  if(process.platform!=='win32'||!this.staleReapBlocked)await rm(this.pidFile,{force:true}).catch(()=>{});
  // Report the preference as it stands now, not as it was at startup:
  // a disable flips the config before stopping, so the state reads
  // 'disabled'; a plain OMH shutdown leaves it enabled and reads 'stopped'.
  const {entry}=await readEvidenceRegistration(this.configPath).catch(()=>({entry:null}));
  this.enabled=entry?.enabled===true;
  this.state=this.enabled?'stopped':'disabled';
  return this.status();
 }
 async #reapStale(){
  // A previous OMH run may have left a server behind (for example after a
  // SIGKILL, which no handler can catch). Never start a second copy: stop
  // the survivor first, but only when it is positively our own server.
  let raw;
  try{raw=await readFile(this.pidFile,'utf8');}catch(error){
   if(process.platform==='win32'){
    if(error.code==='ENOENT'){this.staleReapBlocked=false;return;}
    this.#blockStaleReap();
   }
   return;
  }
  const [pidText,ownerId]=raw.trim().split('\n');
  const pid=Number(pidText);
  if(!Number.isInteger(pid)||pid<=0||pid===process.pid){if(process.platform==='win32')this.staleReapBlocked=false;await rm(this.pidFile,{force:true}).catch(()=>{});return;}
  // The pid file is the only record tying a server to this profile. Both
  // profiles launch the same program, so the command line cannot tell them
  // apart: the owner id recorded at spawn is the first proof. If it is
  // missing or belongs to another profile, ownership cannot be verified —
  // leave the process running and start our own server instead.
  if(ownerId!==this.ownerId){
   if(process.platform==='win32')this.staleReapBlocked=false;
   this.logger?.error?.('OMJB evidence MCP: stale pid file does not belong to this profile; leaving the process alone');
   await rm(this.pidFile,{force:true}).catch(()=>{});
   return;
  }
  if(process.platform==='win32'){
   // All Windows termination happens against a retained, verified process
   // handle. Never signal the recorded numeric PID from Node on this path.
   const [executable,script]=this.entry.command;
   const result=await reapWindowsEvidenceServer(pid,executable,script,this.ownerId);
   if(!['foreign','gone','stopped'].includes(result.state))this.#blockStaleReap(result.reason);
   if(result.state==='foreign')this.logger?.error?.('OMJB evidence MCP: stale pid file points at an unidentified process; leaving it alone');
   this.staleReapBlocked=false;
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
 #blockStaleReap(reason){
  // Keep the live record and refuse to spawn a duplicate on a failed native
  // ownership inspection or an owned process that cannot be stopped.
  this.staleReapBlocked=true;
  throw Error('Could not verify or stop the recorded evidence server'+(reason?' ('+reason+')':'')+'; retry or close the previous instance');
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
  const child=this.child=spawn(node,[entry,`${EVIDENCE_OWNER_ARG}=${this.ownerId}`],{stdio:['pipe','pipe','pipe'],env:evidenceChildEnvironment(process.env,this.entry.environment),windowsHide:true});
  const launched=once(child,'spawn');
  child.stderr.on('data',chunk=>this.logger?.error?.('OMJB evidence MCP:',String(chunk).trim()));
  child.on('error',error=>{
   if(this.stopping||this.child!==child)return;
   this.lastError=error.message;
   this.#cleanupChild();
   this.#scheduleRestart();
  });
  child.on('exit',()=>{
   if(this.stopping||this.child!==child)return;
   const wasConnected=this.connected;
   this.connected=false;
   this.#cleanupChild();
   if(wasConnected)this.logger?.error?.('OMJB evidence MCP exited unexpectedly; scheduling a bounded restart');
   this.#scheduleRestart();
  });
  await launched;
  if(child!==this.child)return;
  this.pid=child.pid??null;
  // Record the profile that owns this server alongside its pid, so a
  // later start can prove ownership before sending a termination signal.
  if(this.pid!==null)await writeFile(this.pidFile,`${this.pid}\n${this.ownerId}\n`,{mode:0o600}).catch(()=>{});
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
  if(this.child){this.child.removeAllListeners();this.child=null;}
  this.pid=null;
  this.pending=new Map();
 }
 async #killChild(){
  const child=this.child;
  if(!child)return;
  this.#cleanupChild();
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
