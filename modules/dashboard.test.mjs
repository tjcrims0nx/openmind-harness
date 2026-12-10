import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, mkdir, readFile, writeFile, rm, symlink} from 'node:fs/promises';
import {createServer, request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {createDashboardServer, startDashboardServer} from '../scripts/omh-dashboard.mjs';
import {PluginRegistry} from './plugin-registry.mjs';
import {SkillProposalStore} from './skill-proposals.mjs';
import {MemoryStore} from './memory.mjs';
import {Scheduler} from './scheduler.mjs';
import {TaskQueue} from './task-queue.mjs';
import {TraceJournal} from './trace-journal.mjs';
import {WorkspaceManager} from './workspaces.mjs';

test('dashboard reads runtime stores over loopback without leaking task or note contents', async t => {
  const state = await mkdtemp(join(tmpdir(), 'omh-dashboard-'));
  t.after(() => rm(state, {recursive: true, force: true}));
  const server = await createDashboardServer(state);
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const page = await fetch(base);
  const home = await page.text();
  // API-only installs must never fall back to another workspace.
  if (page.status === 503) {
    assert.match(home, /OpenUI frontend not built/);
  } else {
    assert.equal(page.status, 200);
    assert.match(home, /<div id="root"><\/div>/);
    assert.match(home, /<title>OpenMind Harness · Chat<\/title>/);
  }
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const route of ['/classic', '/classic/', '/classic?old=1', '/classic/dashboard.js', '/dashboard.js', '/dashboard.css']) {
    assert.equal((await fetch(base + route)).status, 404, route);
  }

  const empty = await (await fetch(base + '/api/state')).json();
  assert.equal(empty.platform.os, process.platform);
  assert.equal(empty.platform.arch, process.arch);
  assert.equal(empty.platform.node, process.versions.node);
  assert.equal(typeof empty.platform.sandboxBackendInstalled, 'boolean');
  assert.equal(empty.counts.queued, 0);
  assert.deepEqual(empty.tasks, []);
  assert.ok(Array.isArray(empty.providers));
  assert.ok(empty.providers.every(p => typeof p.id === 'string' && (p.status === 'configured' || p.status === 'disconnected')));
  assert.ok(empty.providers.every(p => !('key' in p) && !('token' in p) && !('secret' in p)));

  const queue = new TaskQueue(join(state, 'tasks.json'), {
    'agent.run': async () => 'private-output',
    'sandbox.exec': async () => null,
  });
  const [first, second] = await queue.enqueueSequence([
    {kind: 'agent.run', input: {agent: 'reviewer', prompt: 'private-prompt'}},
    {kind: 'sandbox.exec', input: {args: ['private-argument']}},
  ]);
  await new Scheduler(join(state, 'schedules.json'), queue)
    .add({kind: 'sandbox.exec', input: {args: ['private-schedule']}, everyMs: 60000});
  await new MemoryStore(join(state, 'memory.json'))
    .add({title: 'Conventions', content: 'private-memory', approved: true});
  await new WorkspaceManager(join(state, 'team-workspaces')).create('reviewer');
  await new TraceJournal(join(state, 'audit.jsonl'), {enabled: true})
    .record('task.queued', {id: first.id, kind: first.kind, extra: 'private-trace'});

  await new PluginRegistry(join(state, 'plugins.json')).register({
    name: 'test-plugin', version: '1.0.0', description: 'private-description', approved: true,
  });
  await new SkillProposalStore(join(state, 'skill-proposals.json')).propose({
    name: 'test-skill', description: 'private-skill', instructions: 'private-instructions',
  });
  const response = await fetch(base + '/api/state');
  const raw = await response.text();
  assert.equal(response.status, 200);
  assert.doesNotMatch(raw, /private-/);
  const data = JSON.parse(raw);
  assert.equal(data.counts.queued, 2);
  assert.equal(data.workflowSteps[0].dependsOn, first.id);
  assert.deepEqual(data.plugins, [{name: 'test-plugin', version: '1.0.0', enabled: false}]);
  assert.equal(data.skills[0].status, 'pending');
  assert.equal(data.sandbox[0].id, second.id);
  assert.equal(data.sandbox[0].blocked, true);
  assert.deepEqual(data.agents.find(item => item.name === 'reviewer'),
    {name: 'reviewer', queued: 1, running: 0});
  assert.equal(data.schedules[0].enabled, true);
  assert.equal(data.memory[0].title, 'Conventions');
  assert.equal(data.traces[0].id, first.id);
  assert.deepEqual(data.workspaces, ['reviewer']);

  assert.equal((await fetch(base + '/api/state', {method: 'POST'})).status, 405);
  assert.equal((await fetch(base + '/api/state', {headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 403);
  const foreignHost = request(base + '/api/state', {headers: {Host: 'example.test'}});
  foreignHost.end();
  const [denied] = await once(foreignHost, 'response');
  denied.resume();
  assert.equal(denied.statusCode, 403);
  assert.equal((await fetch(base + '/tasks.json')).status, 404);
});

test('dashboard reports a clear error when its port is already in use', async t => {
  const state = await mkdtemp(join(tmpdir(), 'omh-dashboard-port-'));
  t.after(() => rm(state, {recursive: true, force: true}));
  // Occupy a port with a throwaway server so the dashboard cannot bind it.
  const occupier = createServer((req, res) => { res.end('occupied'); });
  await new Promise(resolve => occupier.listen(0, '127.0.0.1', resolve));
  const port = occupier.address().port;
  try {
    let caught;
    try { await startDashboardServer(state, {port}); }
    catch (error) { caught = error; }
    assert.ok(caught, 'dashboard started on an occupied port');
    assert.equal(caught.code, 'EADDRINUSE');
    assert.match(caught.message, new RegExp(String(port)));
    assert.match(caught.message, /already in use/);
    assert.match(caught.message, /OMH_DASHBOARD_PORT/);
  } finally {
    await new Promise(resolve => occupier.close(resolve));
  }
});

test('dashboard CLI exits cleanly with a clear message when its port is already in use', async t => {
  const state = await mkdtemp(join(tmpdir(), 'omh-dashboard-cli-'));
  t.after(() => rm(state, {recursive: true, force: true}));
  const linkedScripts = join(state, 'linked scripts #1');
  await symlink(fileURLToPath(new URL('../scripts', import.meta.url)), linkedScripts, 'junction');
  const occupier = createServer((req, res) => { res.end('occupied'); });
  await new Promise(resolve => occupier.listen(0, '127.0.0.1', resolve));
  const port = occupier.address().port;
  const child = spawn(process.execPath, [join(linkedScripts, 'omh-dashboard.mjs')], {
    env: {...process.env, XDG_CONFIG_HOME:join(state,'config'), OMH_WORKSPACE: state, OMH_STATE_DIR: state, OMH_DASHBOARD_PORT: String(port)},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exit = new Promise(resolve => child.once('close', resolve));
  try {
    const code = await Promise.race([
      exit,
      delay(10000).then(() => { throw Error('dashboard CLI did not exit'); }),
    ]);
    assert.equal(code, 1, 'dashboard CLI exit code on occupied port: ' + stdout + stderr);
    assert.match(stderr, new RegExp(String(port)));
    assert.match(stderr, /already in use/);
    assert.match(stderr, /OMH_DASHBOARD_PORT/);
    assert.doesNotMatch(stderr, /^\s+at\s/m, 'dashboard CLI printed a stack trace on occupied port');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await exit;
    await new Promise(resolve => occupier.close(resolve));
  }
});

test('real dashboard IPC shutdown drains its registered evidence child and closes loopback', async t => {
  const root=await mkdtemp(join(tmpdir(),'omh-dashboard-ipc-'));
  const config=join(root,'config','openmind-harness');
  await mkdir(config,{recursive:true});
  const db=join(root,'evidence.db');
  await writeFile(db,'');
  await writeFile(join(config,'evidence.json'),JSON.stringify({mcp:{'omjb-evidence':{
    type:'local',command:[process.execPath,fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url))],
    enabled:true,environment:{OMJB_DB_PATH:db}
  }}}));
  const child=spawn(process.execPath,[fileURLToPath(new URL('../scripts/omh-dashboard.mjs',import.meta.url))],{
    env:{...process.env,XDG_CONFIG_HOME:join(root,'config'),OMH_STATE_DIR:join(root,'state'),OMH_WORKSPACE:root,OMH_DASHBOARD_PORT:'0'},
    stdio:['ignore','pipe','pipe','ipc']
  });
  const exited=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}));});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await exited.catch(()=>{});await rm(root,{recursive:true,force:true});});
  const ready=new Promise((resolve,reject)=>{
    let output='';
    child.stdout.on('data',chunk=>{
      output+=String(chunk);
      const match=/OpenMind Harness dashboard at (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if(match)resolve(match[1]);
    });
    child.once('exit',()=>reject(Error('Dashboard exited before readiness')));
  });
  const base=await Promise.race([ready,delay(15000,undefined,{ref:false}).then(()=>{throw Error('Dashboard readiness timeout');})]);
  const status=await fetch(base+'/api/plugins/omjb').then(r=>r.json());
  assert.equal(status.connected,true);
  assert.ok(Number.isInteger(status.pid)&&status.pid>0);
  assert.doesNotThrow(()=>process.kill(status.pid,0));
  // Actual competing dashboard processes with distinct random ports must
  // be rejected before they can start/reap evidence or mutate shared state.
  const ownerFile=join(root,'state','dashboard-owner.lock');
  const evidenceOwnerFile=join(config,'dashboard-owner.lock');
  const before=await Promise.all([readFile(ownerFile),readFile(evidenceOwnerFile),readFile(join(config,'omh-evidence-mcp.pid')),readFile(join(config,'evidence.json'))]);
  const compete=async(env,kind)=>{
    const rival=spawn(process.execPath,[fileURLToPath(new URL('../scripts/omh-dashboard.mjs',import.meta.url))],{
      env:{...process.env,OMH_WORKSPACE:root,OMH_STATE_DIR:join(root,'state'),XDG_CONFIG_HOME:join(root,'config'),OMH_DASHBOARD_PORT:'0',...env},
      stdio:['ignore','pipe','pipe']
    });
    let out='',err='';
    rival.stdout.on('data',c=>out+=String(c));
    rival.stderr.on('data',c=>err+=String(c));
    const done=new Promise((resolve,reject)=>{rival.once('error',reject);rival.once('close',(code,signal)=>resolve({code,signal}));});
    try{
      assert.deepEqual(await Promise.race([done,delay(15000,undefined,{ref:false}).then(()=>{throw Error('Competing dashboard did not exit');})]),{code:1,signal:null});
      assert.match(err,new RegExp('ownership unavailable for '+kind));
      assert.doesNotMatch(out,/OpenMind Harness dashboard at/);
      assert.deepEqual(await Promise.all([readFile(ownerFile),readFile(evidenceOwnerFile),readFile(join(config,'omh-evidence-mcp.pid')),readFile(join(config,'evidence.json'))]),before);
      const still=await fetch(base+'/api/plugins/omjb').then(r=>r.json());
      assert.equal(still.pid,status.pid);
      assert.equal(still.connected,true);
      assert.doesNotThrow(()=>process.kill(status.pid,0));
    }finally{if(rival.exitCode===null&&rival.signalCode===null)rival.kill();await done.catch(()=>{});}
  };
  const stateAlias=join(root,'state-alias');
  await symlink(join(root,'state'),stateAlias,'junction');
  await compete({OMH_STATE_DIR:stateAlias,XDG_CONFIG_HOME:join(root,'other-config')},'state');
  const configAlias=join(root,'config-alias');
  await symlink(join(root,'config'),configAlias,'junction');
  await compete({OMH_STATE_DIR:join(root,'other-state'),XDG_CONFIG_HOME:configAlias},'evidence configuration');
  // An extra field is not an authorized shutdown message.
  child.send({type:'omh-shutdown',extra:true});
  assert.equal((await fetch(base+'/api/plugins/omjb')).status,200);
  const acknowledgement=new Promise(resolve=>child.on('message',message=>{if(message?.type==='omh-shutdown-complete')resolve(message);}));
  child.send({type:'omh-shutdown'});
  const result=await Promise.race([Promise.all([acknowledgement,exited]),delay(15000,undefined,{ref:false}).then(()=>{throw Error('IPC shutdown timeout');})]);
  assert.deepEqual(result,[{type:'omh-shutdown-complete'},{code:0,signal:null}]);
  assert.throws(()=>process.kill(status.pid,0),{code:'ESRCH'});
  await assert.rejects(readFile(join(config,'omh-evidence-mcp.pid')),{code:'ENOENT'});
  await assert.rejects(fetch(base+'/api/plugins/omjb'));
  // The records persist until a later process proves the old PID is dead.
  assert.equal(JSON.parse(await readFile(ownerFile,'utf8')).pid,child.pid);
  const restarted=spawn(process.execPath,[fileURLToPath(new URL('../scripts/omh-dashboard.mjs',import.meta.url))],{
    env:{...process.env,XDG_CONFIG_HOME:join(root,'config'),OMH_STATE_DIR:join(root,'state'),OMH_WORKSPACE:root,OMH_DASHBOARD_PORT:'0'},
    stdio:['ignore','pipe','pipe','ipc']
  });
  const restartExit=new Promise((resolve,reject)=>{restarted.once('error',reject);restarted.once('exit',(code,signal)=>resolve({code,signal}));});
  try{
    const restartReady=new Promise((resolve,reject)=>{
      let output='';
      restarted.stdout.on('data',chunk=>{output+=String(chunk);const match=/OpenMind Harness dashboard at (http:\/\/127\.0\.0\.1:\d+)/.exec(output);if(match)resolve(match[1]);});
      restarted.once('exit',()=>reject(Error('Replacement dashboard exited before readiness')));
    });
    const nextBase=await Promise.race([restartReady,delay(15000,undefined,{ref:false}).then(()=>{throw Error('Replacement dashboard readiness timeout');})]);
    const nextStatus=await fetch(nextBase+'/api/plugins/omjb').then(r=>r.json());
    assert.equal(nextStatus.connected,true);
    assert.ok(nextStatus.pid>0);
    assert.equal(JSON.parse(await readFile(ownerFile,'utf8')).pid,restarted.pid);
    assert.equal(JSON.parse(await readFile(evidenceOwnerFile,'utf8')).pid,restarted.pid);
    const ack=new Promise(resolve=>restarted.on('message',m=>{if(m?.type==='omh-shutdown-complete')resolve(m);}));
    restarted.send({type:'omh-shutdown'});
    assert.deepEqual(await Promise.race([Promise.all([ack,restartExit]),delay(15000,undefined,{ref:false}).then(()=>{throw Error('Replacement shutdown timeout');})]),[{type:'omh-shutdown-complete'},{code:0,signal:null}]);
    assert.throws(()=>process.kill(nextStatus.pid,0),{code:'ESRCH'});
  }finally{if(restarted.exitCode===null&&restarted.signalCode===null)restarted.kill();await restartExit.catch(()=>{});}
});
