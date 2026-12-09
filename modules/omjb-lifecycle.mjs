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
import {readFile,writeFile,rename,rm,lstat} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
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

export class EvidenceMcpClient{
 constructor({configPath=evidenceConfigPath(),pidFile,maxRestarts=5,baseDelayMs=1000,maxDelayMs=16000,pingIntervalMs=30000,rpcTimeoutMs=5000,logger=console,bridgeFactory=null}={}){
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
  this.bridge=null;
  this.child=null;
  this.nextId=1;
  this.pending=new Map();
  this.buffer='';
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
  this.pingInFlight=false;
  this.entry=null;
 }
 status(){
  return {name:EVIDENCE_NAME,enabled:this.enabled,connected:this.connected,state:this.state,
   restarts:this.restarts,lastError:this.lastError,lastPingAt:this.lastPingAt,
   tools:[...this.tools],dbPath:this.dbPath,pid:this.pid,...(this.bridge?{bridgeRevision:this.bridge.revision}: {})};
 }
 async start(){
  if(this.starting||this.state==='connected')return this.status();
  this.starting=true;
  try{
   this.stopping=false;
   const {entry,managed}=await readEvidenceRegistration(this.configPath);
   this.entry=entry;
   if(!entry||entry.enabled!==true){this.enabled=false;this.state='disabled';this.dbPath=managed?entry.environment?.OMJB_DB_PATH??null:null;return this.status();}
   if(!managed){this.enabled=true;this.state='failed';this.lastError='Existing omjb-evidence registration is not installer-managed; review it manually';return this.status();}
   this.enabled=true;
   this.dbPath=entry.environment?.OMJB_DB_PATH??null;
   this.state='starting';
   try{
    await this.#reapStale();
    await this.#spawn();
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
  }finally{this.starting=false;}
 }
 // Trusted host only: this is not a model-facing tool. Keep the existing
 // process lifecycle and dispatch through its one connected child.
 async callEvidence(name,args,{authorize,signal}={}){
  const child=this.child;
  if(!child||!this.connected||this.stopping)throw Object.assign(new Error('Evidence MCP unavailable'),{code:'EVIDENCE_UNAVAILABLE'});
  return runAuthorizedEvidence({configPath:this.configPath,database:this.dbPath,name,args,authorize,
   dispatch:async(tool,snapshot)=>{
    const {entry,managed}=await readEvidenceRegistration(this.configPath);
    if(!managed||entry?.enabled!==true||JSON.stringify(entry.command)!==JSON.stringify(this.entry?.command)||entry.environment?.OMJB_DB_PATH!==this.dbPath||this.child!==child||!this.connected||this.stopping)
     throw Object.assign(new Error('Evidence MCP unavailable'),{code:'EVIDENCE_UNAVAILABLE'});
    signal?.throwIfAborted();
    if(this.bridge)return this.bridge.call(tool,snapshot,{signal,timeout:this.rpcTimeoutMs});
    return this.#request('tools/call',{name:tool,arguments:snapshot});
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
  if(this.child)await this.#killChild();
  this.connected=false;
  await rm(this.pidFile,{force:true}).catch(()=>{});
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
  this.child=spawn(node,[entry,`${EVIDENCE_OWNER_ARG}=${this.ownerId}`],{stdio:['pipe','pipe','pipe'],env:evidenceChildEnvironment(process.env,this.entry.environment),windowsHide:true});
  this.pid=this.child.pid??null;
  // Record the profile that owns this server alongside its pid, so a
  // later start can prove ownership before sending a termination signal.
  if(this.pid!==null)await writeFile(this.pidFile,`${this.pid}\n${this.ownerId}\n`,{mode:0o600}).catch(()=>{});
  this.buffer='';
  if(!this.bridgeFactory)this.child.stdout.on('data',chunk=>this.#onData(chunk));
  this.child.stderr.on('data',chunk=>this.logger?.error?.('OMJB evidence MCP:',String(chunk).trim()));
  this.child.on('error',error=>{
   if(this.stopping)return;
   this.lastError=error.message;
   this.#cleanupChild();
   this.#scheduleRestart();
  });
  this.child.on('exit',()=>{
   if(this.stopping)return;
   const wasConnected=this.connected;
   this.connected=false;
   this.#cleanupChild();
   if(wasConnected)this.logger?.error?.('OMJB evidence MCP exited unexpectedly; scheduling a bounded restart');
   this.#scheduleRestart();
  });
 }
 #onData(chunk){
  this.buffer+=chunk;
  let idx;
  while((idx=this.buffer.indexOf('\n'))>=0){
   const line=this.buffer.slice(0,idx);this.buffer=this.buffer.slice(idx+1);
   if(!line.trim())continue;
   let msg;
   try{msg=JSON.parse(line);}catch{continue;}
   if(msg.id===undefined||!this.pending.has(msg.id))continue;
   const {resolve,reject,timer}=this.pending.get(msg.id);
   this.pending.delete(msg.id);
   clearTimeout(timer);
   if(msg.error)reject(new Error(msg.error.message||'MCP request failed'));
   else resolve(msg.result);
  }
 }
 #request(method,params){
  return new Promise((resolve,reject)=>{
   if(!this.child) return reject(new Error('Evidence MCP is not running'));
   const id=this.nextId++;
   const child=this.child;
   const timer=setTimeout(()=>{
    this.pending.delete(id);
    reject(new Error('Evidence MCP request timed out'));
    // MCP cancellation is advisory; never send it to a replacement child.
    if(method==='tools/call'&&this.child===child&&child.stdin.writable){
     try{child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:id,reason:'Request timed out'}})+'\n',()=>{});}catch{}
    }
   },this.rpcTimeoutMs);
   this.pending.set(id,{resolve,reject,timer});
   this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',error=>{
    if(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
   });
  });
 }
 async #initialize(){
  if(this.bridgeFactory){
   const child=this.child;
   const bridge=await this.bridgeFactory(child,{timeout:this.rpcTimeoutMs});
   if(child!==this.child||this.stopping){await bridge.close();throw Error('Evidence MCP disconnected');}
   this.bridge=bridge;
   this.tools=[...bridge.tools];
   return;
  }
  const init=await this.#request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'openmind-harness',version:'0.1.0'}});
  if(init?.serverInfo?.name!=='openmind-jailbreak-lab-evidence')throw new Error('Unexpected evidence MCP server identity');
  const names=new Set();
  const cursors=new Set();
  let cursor;
  do{
   const page=await this.#request('tools/list',cursor===undefined?undefined:{cursor});
   if(!Array.isArray(page?.tools))throw new Error('Invalid evidence MCP tool list');
   for(const tool of page.tools){
    if(!EVIDENCE_TOOLS.includes(tool?.name)||names.has(tool.name))
     throw new Error('Evidence MCP offers tools outside the read-only set');
    names.add(tool.name);
   }
   cursor=page.nextCursor;
   // Each continuation must make progress. Unique allowlisted names bound
   // the number of nonempty pages even if a server keeps issuing new cursors.
   if(cursor!==undefined){
    if(typeof cursor!=='string'||!cursor||!page.tools.length||cursors.has(cursor))
     throw new Error('Invalid evidence MCP tool list continuation');
    cursors.add(cursor);
   }
  }while(cursor!==undefined);
  if(names.size!==EVIDENCE_TOOLS.length)throw new Error('Incomplete evidence MCP read-only tool set');
  this.tools=[...names];
 }
 #startHeartbeat(){
  if(this.pingTimer)clearInterval(this.pingTimer);
  this.pingTimer=setInterval(async()=>{
   // One ping at a time: a slow or hung server must not accumulate
   // pending pings, each of which would count as a separate failure
   // and schedule its own restart when it times out.
   if(this.pingInFlight)return;
   this.pingInFlight=true;
   try{
    if(this.bridge)await this.bridge.ping(this.rpcTimeoutMs);
    else await this.#request('ping');
    this.lastPingAt=new Date().toISOString();
    // A healthy heartbeat clears the consecutive-failure count, so an
    // occasional crash is retried while a crash loop still hits the bound.
    this.failures=0;
   }catch(error){
    if(this.stopping)return;
    this.lastError=error.message;
    this.connected=false;
    await this.#killChild();
    this.#scheduleRestart();
   }finally{
    this.pingInFlight=false;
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
  for(const {reject,timer} of this.pending.values()){clearTimeout(timer);reject(new Error('Evidence MCP disconnected'));}
  this.pending.clear();
  this.buffer='';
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
