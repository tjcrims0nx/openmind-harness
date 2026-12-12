/** OMH capability diagnostics. No credentials or user files are inspected. */
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runSandbox,sandboxAvailable} from './sandbox.mjs';

function commandProbe(command,args,{spawn=spawnSync}={}) {
 try {
  const result=spawn(command,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000,maxBuffer:8192});
  return {available:result.status===0,version:result.status===0 ? String(result.stdout||'').trim().slice(0,120) : null};
 } catch {return {available:false,version:null};}
}
/** Categorize a failed namespace probe without treating installed bwrap as isolation. */
export function sandboxProbeFailure(result){
 const stderr=String(result?.stderr||'').slice(0,2048);
 if(/(?:mount|proc).{0,90}(?:proc|mount)|proc.{0,90}(?:permission denied|operation not permitted)/i.test(stderr))
  return 'host blocked Bubblewrap /proc mount or mount namespace';
 if(/operation not permitted|permission denied|user namespaces?|namespace creation/i.test(stderr))
  return 'host denied a required namespace or mount permission';
 if(result?.timedOut)return 'sandbox probe timed out';
 return 'sandbox execution probe failed';
}

export async function diagnose({platform=process.platform,nodeVersion=process.versions.node,spawn=spawnSync,sandboxRun=runSandbox}={}) {
 const nodeMajor=Number(String(nodeVersion).split('.')[0]);
 const node={supported:Number.isInteger(nodeMajor)&&nodeMajor>=22,version:String(nodeVersion)};
 const bubblewrap=platform==='linux'?commandProbe('bwrap',['--version'],{spawn}):{available:false,version:null};
 const windows=platform==='win32';
 const installed=windows?process.platform==='win32'&&sandboxAvailable():bubblewrap.available;
 let isolation={supported:false,verified:false,reason:platform==='linux'?'bubblewrap not installed':windows?'Windows x64 executor unavailable':'Unsupported host'};
 if(windows&&installed){
  const tmp=await mkdtemp(join(tmpdir(),'omh-doctor-'));
  try{
   const fixture=join(tmp,'host-only.txt');
   await writeFile(fixture,'private');
   const result=await sandboxRun({workspace:tmpdir(),command:'cmd',args:['/c',`if exist "${fixture}" (exit /b 1) else (echo isolated)`],timeoutMs:10000});
   const verified=result.exitCode===0&&result.stdout.trim()==='isolated'&&!result.timedOut&&!result.outputTruncated;
   isolation={supported:true,verified,reason:verified?'AppContainer host-file probe passed':'Windows containment probe failed'};
  }catch{isolation={supported:true,verified:false,reason:'Windows containment probe failed'};}
  finally{await rm(tmp,{recursive:true,force:true});}
 }
 if(platform==='linux'&&bubblewrap.available) {
  const tmp=await mkdtemp(join(tmpdir(),'omh-doctor-'));
  try {
   const result=await sandboxRun({workspace:tmp,command:'sh',args:['-c','test -d /workspace && test ! -e /etc/passwd && test ! -e /etc/shadow'],timeoutMs:5000});
   const verified=result.exitCode===0&&!result.timedOut&&!result.outputTruncated;
   isolation={supported:true,verified,reason:verified?'mount namespace smoke probe passed':sandboxProbeFailure(result)};
  } catch(error){isolation={supported:true,verified:false,reason:!process.env.OMH_CGROUP_ROOT&&sandboxRun===runSandbox?'delegated cgroup v2 execution pool required':'sandbox execution probe failed'};}
  finally {await rm(tmp,{recursive:true,force:true});}
 }
 return {
  schema:'omh.doctor.v1',
  node,
  sandbox:{platform,engine:windows?'windows-appcontainer':'bubblewrap',installed,...isolation},
  warnings:[
   ...(!node.supported?['Node.js 22 or newer is required']:[]),
   ...(!isolation.verified?['OS execution isolation is not verified; sandbox tasks must fail closed']:[]),
   'MCP model connection and provider authentication require separate live verification'
  ]
 };
}
