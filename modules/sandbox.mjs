/** OS isolation backends. No fallback to unrestricted execution. */
import {reserveLinuxQuota} from './linux-quota.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {realpath,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const COMMANDS=new Set(['node','python3','git','sh']);
const windowsRunner=fileURLToPath(new URL('./bin/omh-executor.exe',import.meta.url));
export function sandboxArgs({workspace,command,args=[],network=false}={}) {
  if(!isAbsolute(workspace||''))throw new TypeError('Workspace must be absolute');
  if(!COMMANDS.has(command)||!Array.isArray(args)||args.some(a=>typeof a!=='string'||a.includes('\0')))throw new TypeError('Command or args not allowed');
  if(network)throw new Error('Networked sandbox execution is not supported');
  return ['--die-with-parent','--new-session','--unshare-all','--ro-bind','/usr','/usr','--ro-bind-try','/bin','/bin','--ro-bind-try','/lib','/lib','--ro-bind-try','/lib64','/lib64','--proc','/proc','--dev','/dev','--tmpfs','/tmp','--bind',workspace,'/workspace','--chdir','/workspace','--setenv','HOME','/tmp','--setenv','PATH','/usr/bin:/bin','--',command,...args];
}
export function isolatedArgs(opts){return sandboxArgs(opts);}
export function sandboxAvailable(){
  if(process.platform==='win32')return process.arch==='x64'&&existsSync(windowsRunner);
  return process.platform==='linux'&&spawnSync('/usr/bin/bwrap',['--version'],{stdio:'ignore'}).status===0;
}
function windowsHostEnvironment(){
  // Windows resolves AppContainer profiles and system resources in the
  // trusted launcher. The launcher constructs the guest environment separately.
  const keys=['SystemRoot','windir','SystemDrive','ProgramData','ALLUSERSPROFILE','APPDATA','LOCALAPPDATA','USERPROFILE','PUBLIC','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','TEMP','TMP','ComSpec','PATHEXT','OS','USERNAME','USERDOMAIN','HOMEDRIVE','HOMEPATH'];
  return {...Object.fromEntries(keys.filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]])),PATH:join(process.env.SystemRoot,'System32')};
}
export async function runSandbox({workspace,command,args=[],timeoutMs=30000,maxOutputBytes=65536,signal,network=false}={}) {
  signal?.throwIfAborted();
  if(network!==false)throw Error('Networked sandbox execution is not supported');
  if(!sandboxAvailable())throw new Error('Sandbox unavailable on this host');
  if(!isAbsolute(workspace||''))throw new TypeError('Workspace must be absolute');
  if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>300000||!Number.isInteger(maxOutputBytes)||maxOutputBytes<1||maxOutputBytes>1048576)throw new RangeError('Invalid sandbox limits');
  const windows=process.platform==='win32';
  if(windows&&(!['cmd','sort','findstr'].includes(command)||!Array.isArray(args)||args.length>64||
    args.some(a=>typeof a!=='string'||a.length>8192||a.includes('\0'))||
    command==='cmd'&&(args.length!==2||args[0]!=='/c'||!args[1])))throw TypeError('Command or args not allowed');
  await mkdir(workspace,{recursive:true});
  const path=await realpath(workspace);
  const argv=windows?[createHash('sha256').update(path).digest('hex'),String(process.pid),String(timeoutMs),command,...args]:
    isolatedArgs({workspace:path,command,args});
  signal?.throwIfAborted();
  const quota=windows?null:await reserveLinuxQuota();
  // Only this fixed bootstrap runs before containment. Arguments are passed
  // as distinct argv entries and never interpolated into the shell program.
  const launch=windows?argv:['-c','printf "%s" "$$" > "$1/cgroup.procs" || exit 125; shift; exec /usr/bin/bwrap "$@"','omh-quota',quota.dir,...argv];
  try{
   signal?.throwIfAborted();
   return await new Promise((ok,fail)=>{
    const child=spawn(windows?windowsRunner:'/bin/sh',launch,{
      stdio:['pipe','pipe','pipe'],windowsHide:true,
      ...(windows?{cwd:join(process.env.SystemRoot,'System32')}:{}),
      env:windows?windowsHostEnvironment(): {PATH:'/usr/bin:/bin'},
    });
    child.stdin.on('error',()=>{});
    child.stdin.end();
    const stdout=[],stderr=[];
    let bytes=0,timedOut=false,overflow=false,cancelling=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL')},timeoutMs);
    const abort=()=>{
      if(child.exitCode===null&&child.signalCode===null)cancelling=child.kill('SIGKILL');
    };
    signal?.addEventListener('abort',abort,{once:true});
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
    const onData=chunks=>buf=>{
      if(overflow)return;
      bytes+=buf.length;
      if(bytes>maxOutputBytes){overflow=true;child.kill('SIGKILL');return;}
      chunks.push(buf);
    };
    child.stdout.on('data',onData(stdout));child.stderr.on('data',onData(stderr));
    child.once('error',e=>{cleanup();fail(e);});
    child.once('close',(code,processSignal)=>{
      cleanup();
      if(cancelling&&processSignal==='SIGKILL')fail(signal.reason);
      else ok({exitCode:code,signal:processSignal,stdout:Buffer.concat(stdout).toString(),
        stderr:Buffer.concat(stderr).toString(),timedOut,outputTruncated:overflow});
    });
  });
  }finally{if(quota)await quota.release();}
}
