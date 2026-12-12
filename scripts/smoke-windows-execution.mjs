import assert from 'node:assert/strict';
import {access,mkdtemp,rm,writeFile,realpath} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {pathToFileURL} from 'node:url';
const moduleUrl=process.argv[2]?pathToFileURL(process.argv[2]):new URL('../modules/sandbox.mjs',import.meta.url);
const {runSandbox,sandboxAvailable}=await import(moduleUrl);

assert.equal(process.platform,'win32');
assert.ok(sandboxAvailable(),'installed Windows executor required');
const workspace=await mkdtemp(join(tmpdir(),'omh-windows-test-'));
const outside=join(workspace,'operator-private.txt');
const run=(script,options={})=>runSandbox({workspace,command:'cmd',args:['/c',script],...options});
try {
  await writeFile(outside,'operator-only');
  process.env.OMH_PRIVATE_EXECUTION_FIXTURE='must-not-be-inherited';
  const first=await run('echo contained>local.txt && type local.txt');
  assert.equal(first.exitCode,0,first.stderr);
  assert.match(first.stdout,/contained/);
  assert.match((await run('type local.txt')).stdout,/contained/);
  const sorted=await runSandbox({workspace,command:'sort',args:['local.txt']});
  assert.equal(sorted.exitCode,0,sorted.stderr);
  assert.match(sorted.stdout,/contained/);
  assert.equal((await run('if defined OMH_PRIVATE_EXECUTION_FIXTURE exit /b 13')).exitCode,0);
  const denied=await run('type "'+outside+'"');
  assert.notEqual(denied.exitCode,0);
  assert.doesNotMatch(denied.stdout,/operator-only/);
  assert.equal((await run('exit /b 7')).exitCode,7);
  const timed=await run('for /L %i in (1,1,2147483647) do @rem wait',{timeoutMs:1000});
  assert.equal(timed.timedOut,true);
  const overflow=await run('for /L %i in (1,1,100) do @echo abcdefghijk',{maxOutputBytes:32});
  assert.equal(overflow.outputTruncated,true);
  await assert.rejects(run('echo nope',{network:true}),/Networked/);
  const profile=(await run('cd')).stdout.trim();
  assert.ok(profile.toLowerCase().startsWith(join(process.env.LOCALAPPDATA,'Packages','OpenMind.Harness.').toLowerCase()));
  async function waitFor(path){
    for(let n=0;n<100;n++){if(await access(path).then(()=>true,()=>false))return;await delay(50);}
    assert.fail('Contained command did not reach its ready marker');
  }
  const loop='for /L %i in (1,1,2147483647) do @rem active';
  const stop=new AbortController();
  const cancelled=run('echo ready>cancel.ready & '+loop,{signal:stop.signal});
  await waitFor(join(profile,'cancel.ready'));
  stop.abort(new Error('operator cancelled'));
  await assert.rejects(cancelled,e=>e===stop.signal.reason);

  // Abruptly lose the Node host, not just its JS AbortController. Observe the
  // actual native launcher and guest PIDs, then wait for both to disappear.
  const source="import {runSandbox} from "+JSON.stringify(moduleUrl.href)+"; await runSandbox(JSON.parse(process.argv[1]));";
  const host=spawn(process.execPath,['--input-type=module','-e',source,JSON.stringify({workspace,command:'cmd',args:['/c','echo ready>crash.ready & '+loop],timeoutMs:30000})],{stdio:'ignore'});
  const closed=once(host,'close');
  try{
    await waitFor(join(profile,'crash.ready'));
    const script=`$h=Get-CimInstance Win32_Process -Filter 'ParentProcessId = ${host.pid}' | Where-Object Name -EQ 'omh-executor.exe'; if (!$h) { exit 1 }; $g=Get-CimInstance Win32_Process -Filter ("ParentProcessId = "+$h.ProcessId) | Where-Object Name -EQ 'cmd.exe'; if (!$g) { exit 2 }; Write-Output $h.ProcessId,$g.ProcessId`;
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{timeout:10000});
    const pids=stdout.trim().split(/\s+/).map(Number);
    assert.equal(pids.length,2);
    host.kill('SIGKILL');await closed;
    for(const pid of pids){
      let alive=true;
      for(let i=0;i<100&&alive;i++){try{process.kill(pid,0);}catch(e){if(e.code!=='ESRCH')throw e;alive=false;}if(alive)await delay(50);}
      assert.equal(alive,false,'host loss must terminate the launcher and guest');
    }
  }finally{if(host.exitCode===null&&host.signalCode===null)host.kill('SIGKILL');await closed;}
  if(process.env.OMH_WINDOWS_TEST_PROBE){
    const exe=process.env.OMH_WINDOWS_TEST_PROBE;
    const id=createHash('sha256').update(await realpath(workspace)).digest('hex');
    const probe=(mode)=>promisify(execFile)(join(dirname(exe),'acceptance-driver.exe'),[id,String(process.pid),exe,mode],{timeout:20000});
    assert.match((await probe('identity')).stdout,/capability-free container inside job/);
    let connections=0;
    const listener=createServer(socket=>{
      connections++;
      socket.on('error',error=>{if(error.code!=='ECONNRESET')throw error;});
      socket.end();
    });
    await new Promise(ok=>listener.listen(0,'127.0.0.1',ok));
    try{
      await promisify(execFile)(exe,['control-'+listener.address().port],{timeout:5000});
      const network=await probe('network-'+listener.address().port);
      assert.equal(connections,1,'only the uncontained positive control reached the host listener');
      console.log('Guest loopback probe denied.',network.stdout.trim());
    }finally{await new Promise(ok=>listener.close(ok));}
    assert.match((await probe('per-job-memory')).stdout,/second commitment denied/);
    const outcomes=await Promise.allSettled(Array.from({length:8},()=>probe('memory')));
    const granted=outcomes.filter(x=>x.status==='fulfilled'&&x.value.stdout.includes('commit granted')).length;
    const denied=outcomes.filter(x=>x.status==='rejected'&&x.reason.code===10&&x.reason.stdout.includes('commit denied')).length;
    assert.ok(granted>0&&denied>0&&granted+denied===8,'aggregate memory cap must deny commitments across independent jobs');

  }
  console.log('Verified isolated execution, private workspace persistence, host file denial, environment, exit, deadline, and output limit.');
} finally {await rm(workspace,{recursive:true,force:true});}
