import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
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
  console.log('Verified isolated execution, private workspace persistence, host file denial, environment, exit, deadline, and output limit.');
} finally {await rm(workspace,{recursive:true,force:true});}
