// Additional Windows lane tests; portable shape and own-child fixture can also be checked on Linux.
import {runOwnershipProbe} from './owned-process-probe.mjs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EvidenceMcpClient,windowsEvidenceReapSpec,evidenceChildEnvironment,evidenceOwnerId,EVIDENCE_OWNER_ARG} from './omjb-lifecycle.mjs';

const serverPath=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));

async function fixture({enabled=true,managed=true}={}){
 const root=await mkdtemp(join(tmpdir(),'omh-omjb-lifecycle-'));
 const configDir=join(root,'opencode');
 await mkdir(configDir,{recursive:true});
 const configPath=join(configDir,'opencode.json');
 const db=join(root,'evidence.db');
 await writeFile(db,'');
 const command=managed?[process.execPath,serverPath]:[process.execPath,'/custom/evidence.mjs'];
 const entry=enabled?{type:'local',command,enabled:true,timeout:10000,environment:{OMJB_DB_PATH:db}}:null;
 const config={model:'google/gemini-3.5-flash-lite',mcp:entry?{'omjb-evidence':entry}:{}};
 await writeFile(configPath,JSON.stringify(config));
 const clients=[];
 const client=(opts={})=>{
  const c=new EvidenceMcpClient({configPath,maxRestarts:3,baseDelayMs:10,maxDelayMs:50,pingIntervalMs:60000,rpcTimeoutMs:5000,logger:{error(){ }},...opts});
  clients.push(c);
  return c;
 };
 const cleanup=async()=>{
  for(const c of clients)await c.stop().catch(()=>{});
  await rm(root,{recursive:true,force:true});
 };
 return {root,configPath,db,client,cleanup};
}

async function waitFor(fn,timeoutMs=5000){
 const deadline=Date.now()+timeoutMs;
 for(;;){
  if(await fn())return;
  if(Date.now()>deadline)throw new Error('timed out waiting for condition');
  await new Promise(r=>setTimeout(r,25));
 }
}

function isAlive(pid){
 try{process.kill(pid,0);return true;}catch{return false;}
}


test('Windows evidence reaping accepts only exact three-argument shapes and never inherits credentials',()=>{
 const exe='C:\\Program Files\\OpenMind Harness\\OpenMind Harness.exe';
 const script='D:\\Room with spaces\\plugins\\omjb-mcp\\server.mjs';
 const owner='0123456789abcdef0123456789abcdef',marker=EVIDENCE_OWNER_ARG+'='+owner;
 const pid=process.pid===12345?12346:12345;
 const spec=windowsEvidenceReapSpec(pid,exe,script,owner,'C:\\Windows');
 assert.ok(spec);
 assert.equal(spec.powershell,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
 assert.deepEqual(spec.env.OMH_REAP_COMMANDLINES.split('\x1f'),[
  '"'+exe+'" "'+script+'" '+marker,
  '"'+exe+'" "'+script+'" "'+marker+'"'
 ]);
 assert.deepEqual(Object.keys(spec.env).sort(),['OMH_REAP_COMMANDLINES','OMH_REAP_EXE','OMH_REAP_PID','PATH','PSModulePath','SystemRoot','WINDIR'].sort());
 assert.equal(spec.env.OMH_REAP_EXE,exe);
 // Delimit only the approved shapes, including all quote variants for simple paths.
 const simpleExe='C:\\node.exe',simpleScript='D:\\plugins\\omjb-mcp\\server.mjs';
 for(const [image,path] of [[simpleExe,simpleScript],[exe,simpleScript],[simpleExe,script]]){
  const quoted=x=>'"'+x+'"';
  const expected=[];
  for(const a of image===exe?[quoted(image)]:[image,quoted(image)])
   for(const b of path===script?[quoted(path)]:[path,quoted(path)])
    expected.push(a+' '+b+' '+marker,a+' '+b+' '+quoted(marker));
  assert.deepEqual(windowsEvidenceReapSpec(pid,image,path,owner,'C:\\Windows').env.OMH_REAP_COMMANDLINES.split('\x1f'),expected);
 }
 for(const params of [
  [pid,'C:\\bad\x1fnode.exe',script,owner,'C:\\Windows'],
  [pid,exe,'D:\\bad\x1fpath\\plugins\\omjb-mcp\\server.mjs',owner,'C:\\Windows'],
  [pid,exe,script,'\x1f'+owner.slice(1),'C:\\Windows'],
  [0,exe,script,owner,'C:\\Windows'],
  [process.pid,exe,script,owner,'C:\\Windows'],
  [pid,'node.exe',script,owner,'C:\\Windows'],
  [pid,exe,script+' extra',owner,'C:\\Windows'],
  [pid,exe,script,owner+' malicious','C:\\Windows'],
  [pid,exe+'"',script,owner,'C:\\Windows'],
  [pid,exe,script,owner,'not-absolute'],
  [pid,exe,script,'wrong', 'C:\\Windows']
 ])assert.equal(windowsEvidenceReapSpec(...params),null);
});

test('stale ownership with space-containing registered paths preserves foreign marker and reaps the exact instance',async t=>{
 const {root,configPath,client,cleanup}=await fixture();
 const children=[];
 t.after(async()=>{
  for(const child of children){
   if(child.exitCode===null&&child.signalCode===null)try{child.kill('SIGKILL');}catch{}
   await waitFor(()=>child.exitCode!==null||child.signalCode!==null).catch(()=>{});
  }
  await cleanup();
 });
 const space=join(root,'paths with spaces','plugins','omjb-mcp');
 await mkdir(space,{recursive:true});
 const script=join(space,'server.mjs');
 await copyFile(serverPath,script);
 await copyFile(fileURLToPath(new URL('../plugins/omjb-mcp/query.py',import.meta.url)),join(space,'query.py'));
 // The Windows fixture exercises quoting in both executable and script. On
 // Linux/macOS use the actual Node binary and a script path with spaces;
 // the Mac mounted-app acceptance also verifies the real spaced executable.
 let exe=process.execPath;
 if(process.platform==='win32'){
  exe=join(root,'paths with spaces','node fixture.exe');
  await copyFile(process.execPath,exe);
 }
 const config=JSON.parse(await readFile(configPath,'utf8'));
 config.mcp['omjb-evidence'].command=[exe,script];
 await writeFile(configPath,JSON.stringify(config));
 const owner=evidenceOwnerId(configPath);
 const pidFile=join(configPath,'..','omh-evidence-mcp.pid');
 function launch(marker){
  const child=spawn(exe,[script,EVIDENCE_OWNER_ARG+'='+marker],
   {stdio:['pipe','pipe','pipe'],env:evidenceChildEnvironment(process.env,{OMJB_DB_PATH:join(root,'evidence.db')}),windowsHide:true});
  children.push(child);return child;
 }
 const foreign=launch(owner==='f'.repeat(32)?'e'.repeat(32):'f'.repeat(32));
 assert.ok(isAlive(foreign.pid));
 await writeFile(pidFile,foreign.pid+'\n'+owner+'\n');
 const first=client();const firstStatus=await first.start();
 assert.equal(firstStatus.state,'connected',firstStatus.lastError??undefined);assert.notEqual(firstStatus.pid,foreign.pid);
 assert.ok(isAlive(foreign.pid),'wrong live marker must survive even when the pid record has this profile owner');
 await first.stop();
 const stale=launch(owner);assert.ok(isAlive(stale.pid));
 const staleExited=new Promise(resolve=>stale.once('exit',resolve));
 await writeFile(pidFile,stale.pid+'\n'+owner+'\n');
 const second=client();const secondStatus=await second.start();
 assert.equal(secondStatus.state,'connected',secondStatus.lastError??undefined);assert.notEqual(secondStatus.pid,stale.pid);
 assert.equal(isAlive(stale.pid),false,'the positively owned spaced-path stale server must exit before replacement');
 await waitFor(()=>stale.exitCode!==null||stale.signalCode!==null);
 await staleExited;
 assert.ok(isAlive(secondStatus.pid));
 assert.ok(isAlive(foreign.pid),'foreign marker continues to survive the real stale reaping');
 await second.stop();
 if(process.platform==='win32'){
  // A PID outside the platform's supported identity range must block, not
  // start another process or discard the exact owned stale record on stop.
  const indeterminate='2147483648\n'+owner+'\n';
  await writeFile(pidFile,indeterminate);
  const blocked=client({maxRestarts:0});
  const state=await blocked.start();
  assert.equal(state.state,'failed');assert.equal(state.connected,false);assert.equal(state.pid,null);
  assert.match(state.lastError,/Could not verify or stop the recorded evidence server/);
  assert.equal(await readFile(pidFile,'utf8'),indeterminate);
  await blocked.stop();assert.equal(await readFile(pidFile,'utf8'),indeterminate);
  // Remove only this synthetic record before ordinary cleanup.
  await rm(pidFile,{force:true});
 }
});

test('noninteractive ownership helper gets EOF; failure diagnostics retain only allowlisted phases',async()=>{
 const fixture=(script,limit=4000)=>runOwnershipProbe(process.execPath,['-e',script],evidenceChildEnvironment(),limit);
 assert.deepEqual(await fixture("process.stdin.resume();process.stdin.on('end',()=>console.log('foreign'));"),{state:'foreign'});
 for(const stage of ['query-assembly','query-options','query-construct','query-get','query-validate']){
  assert.deepEqual(await fixture("process.stderr.write('do-not-log-this\\nomh-owner:lookalike-secret\\nomh-owner:"+stage+"\\nomh-owner:"+stage+"-suffix\\n');console.log('blocked');"),{state:'blocked',reason:'inspection:'+stage});
 }
 for(const stage of ['query-assembly','query-options','query-construct','query-get']){
  assert.deepEqual(await fixture("process.stderr.write('omh-owner:"+stage+"\\nomh-owner:secret-later\\n');setInterval(()=>{},10000);",1500),{state:'blocked',reason:'deadline:'+stage});
 }
 assert.deepEqual(await fixture("process.stderr.write('omh-owner:query-load\\nomh-owner:query-assembly-suffix\\n');console.log('blocked');"),{state:'blocked',reason:'inspection:startup'});
 assert.deepEqual(await fixture("console.log('wrong-result');"),{state:'blocked',reason:'invalid-output:startup'});
 assert.deepEqual(await fixture("process.stderr.write('oversize'.repeat(1024));"),{state:'blocked',reason:'output-limit:startup'});
 assert.deepEqual(await fixture("process.stderr.write('omh-owner:open\\n');setInterval(()=>{},10000);",1500),{state:'blocked',reason:'deadline:open'});
});

test('stop joins the in-flight startup before an app profile can be removed',async t=>{
 const {client,cleanup,configPath}=await fixture();t.after(cleanup);
 let observeOpening,finishOpening;
 const opening=new Promise(r=>{observeOpening=r;});
 const hold=new Promise(r=>{finishOpening=r;});
 const c=client({bridgeFactory:async()=>{
  observeOpening();await hold;
  return {tools:[],close:async()=>{}};
 }});
 const starting=c.start();
 // A failed setup must fail the test, not leave it waiting for an event.
 await Promise.race([opening,starting.then(()=>{throw Error('startup settled before handshake');})]);
 let stopped=false;
 const stopping=c.stop().then(()=>{stopped=true;});
 try{
  await new Promise(r=>setTimeout(r,80));
  assert.equal(stopped,false,'must wait for in-flight initialisation or its cancellation');
 }finally{finishOpening();await Promise.all([starting,stopping]);}
 assert.equal(c.status().state,'stopped');assert.equal(c.status().pid,null);
 await assert.rejects(readFile(join(configPath,'..','omh-evidence-mcp.pid')),{code:'ENOENT'});
});
