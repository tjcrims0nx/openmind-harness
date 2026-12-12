import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,realpath} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {pathToFileURL} from 'node:url';
const {runSandbox,sandboxAvailable}=await import(process.argv[2]?pathToFileURL(process.argv[2]):new URL('../modules/sandbox.mjs',import.meta.url));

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
