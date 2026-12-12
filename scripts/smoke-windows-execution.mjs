import assert from 'node:assert/strict';
import {copyFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {runSandbox,sandboxAvailable} from '../modules/sandbox.mjs';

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
    const location=await run('cd');
    assert.equal(location.exitCode,0,location.stderr);
    const profile=location.stdout.trim();
    assert.ok(profile.toLowerCase().startsWith(join(process.env.LOCALAPPDATA,'Packages','OpenMind.Harness.').toLowerCase()));
    // The acceptance executable is ordinary input in this disposable
    // workspace, independent of the CI account's source-directory ACLs.
    await copyFile(process.env.OMH_WINDOWS_TEST_PROBE,join(profile,'probe.exe'));
    // A file copied by the elevated CI account can inherit a directory ACL
    // that allows data reads but not execution. Grant RX on this single test
    // executable to the restricted package token and ordinary user groups.
    const fixture=join(profile,'probe.exe');
    execFileSync('icacls.exe',[fixture,'/grant','*S-1-1-0:RX','*S-1-15-2-2:RX','*S-1-15-2-1:RX']);
    const binary='.\\probe.exe';
    const systemTool=await run('whoami.exe /user');
    console.log('Inbox child exit:',systemTool.exitCode,'diagnostic:',systemTool.stderr.trim());

    const identity=await run(binary+' identity');
    if(identity.exitCode!==0){
      console.log('Fixture ACL',execFileSync('icacls.exe',[fixture],{encoding:'utf8'}));
      const absolute=await run('"'+process.env.OMH_WINDOWS_TEST_PROBE+'" identity');
      console.log('Independently installed fixture exit:',absolute.exitCode,'diagnostic:',absolute.stderr.trim());
    }
    assert.equal(identity.exitCode,0,identity.stderr);
    assert.match(identity.stdout,/capability-free container inside job/);
    const listener=createServer(socket=>socket.end());
    await new Promise(ok=>listener.listen(0,'127.0.0.1',ok));
    try{
      const blocked=await run(binary+' network-'+listener.address().port);
      assert.equal(blocked.exitCode,0,blocked.stderr);
    }finally{await new Promise(ok=>listener.close(ok));}
    const memory=await run('start "" /b '+binary+' memory & '+binary+' memory & '+binary+' hold');
    assert.match(memory.stdout,/commit granted/);
    assert.match(memory.stdout,/commit denied/);
  }
  console.log('Verified isolated execution, private workspace persistence, host file denial, environment, exit, deadline, and output limit.');
} finally {await rm(workspace,{recursive:true,force:true});}
