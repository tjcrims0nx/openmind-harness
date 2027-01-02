import {fileURLToPath} from 'node:url';
import {connectPortableEvidence} from './omjb-portable-transport.mjs';
import {prepareOwnerLease,ownerLeaseEnvironment,waitOwnerLeaseReady} from './omjb-owner-control.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EvidenceMcpClient,evidenceChildEnvironment,readEvidenceRegistration,setEvidenceEnabled,evidenceOwnerId,EVIDENCE_TOOLS,EVIDENCE_OWNER_ARG} from './omjb-lifecycle.mjs';

const serverPath=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));
// Synthetic servers intentionally test the protocol, not lease internals.
// On Darwin they still enroll in the same private control contract; no mocked
// signal, ownership predicate, or skipped applicable lifecycle test.
function fixtureLeaseSetup(){
 if(process.platform!=='darwin')return '';
 return `const {attachOwnerLease}=await import(${JSON.stringify(new URL('./omjb-owner-control.mjs',import.meta.url).href)});
 await attachOwnerLease({dir:process.env.OMH_EVIDENCE_OWNER_CONTROL_DIR,id:process.env.OMH_EVIDENCE_OWNER_CONTROL_ID,owner:process.argv[2].split('=')[1],drain:async()=>{process.stdin.destroy()},onExit:()=>process.exit(0)});`;
}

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

test('lifecycle starts the registered server and reports the five read-only tools',async t=>{
 const {client,cleanup}=await fixture();
 t.after(cleanup);
 const c=client({pingIntervalMs:100});
 const status=await c.start();
 assert.equal(status.state,'connected');
 assert.equal(status.enabled,true);
 assert.equal(status.connected,true);
 assert.deepEqual(status.tools,EVIDENCE_TOOLS);
 assert.equal(typeof status.pid,'number');
 assert.ok(isAlive(status.pid));
 assert.equal(status.dbPath.endsWith('evidence.db'),true);
 await waitFor(()=>c.status().lastPingAt!==null);
 await c.stop();
 assert.equal(c.status().state,'stopped');
 assert.equal(c.status().connected,false);
 assert.equal(isAlive(status.pid),false);
});

test('evidence environment allowlist excludes unrelated credentials and registration launch overrides',()=>{
 const parent={PATH:'/bin',SYSTEMROOT:'system',ELECTRON_RUN_AS_NODE:'1',OMJB_PYTHON:'python3',
  OMH_DASHBOARD_ADMIN_TOKEN:'synthetic-admin',OPENAI_API_KEY:'synthetic-provider',
  ANTHROPIC_API_KEY:'synthetic-provider',NODE_OPTIONS:'synthetic-option',UNKNOWN_SECRET:'synthetic'};
 const registration={OMJB_DB_PATH:'fixture.db',PATH:'untrusted-path',NODE_OPTIONS:'untrusted-option',
  ELECTRON_RUN_AS_NODE:'0',GEMINI_API_KEY:'synthetic-provider'};
 assert.deepEqual(evidenceChildEnvironment(parent,registration,'linux'),{
  PATH:'/bin',SYSTEMROOT:'system',ELECTRON_RUN_AS_NODE:'1',OMJB_DB_PATH:'fixture.db',OMJB_PYTHON:'python3'
 });
 assert.deepEqual(evidenceChildEnvironment({Path:'windows-path',SystemRoot:'windows-root',Temp:'temp',Omh_Dashboard_Admin_Token:'synthetic'},
  {Omjb_Db_Path:'fixture.db',Omjb_Python:'python.exe',Path:'untrusted-path'},'win32'),
  {PATH:'windows-path',SYSTEMROOT:'windows-root',TEMP:'temp',OMJB_DB_PATH:'fixture.db',OMJB_PYTHON:'python.exe'});
 assert.deepEqual(evidenceChildEnvironment({}, {OMJB_DB_PATH:42,NODE_OPTIONS:'untrusted'},'linux'),{});
});

test('real evidence server does not inherit synthetic credentials from parent or registration', {skip:process.platform!=='linux'?'Linux procfs environment inspection':false}, async t=>{
 const f=await fixture();
 t.after(f.cleanup);
 const parentKeys=['OMH_DASHBOARD_ADMIN_TOKEN','OPENAI_API_KEY','ANTHROPIC_API_KEY','OMH_TEST_UNRELATED_SECRET'];
 const old=Object.fromEntries(parentKeys.map(key=>[key,process.env[key]]));
 try{
  for(const key of parentKeys)process.env[key]='synthetic-isolation-test';
  const config=JSON.parse(await readFile(f.configPath,'utf8'));
  const entry=config.mcp['omjb-evidence'];
  entry.environment.GEMINI_API_KEY='synthetic-registration-test';
  entry.environment.OMH_TEST_CONFIG_SECRET='synthetic-registration-test';
  await writeFile(f.configPath,JSON.stringify(config));
  const c=f.client();
  const status=await c.start();
  assert.equal(status.state,'connected');
  assert.deepEqual(status.tools,EVIDENCE_TOOLS);
  // Only inspect variable names and the known temporary fixture path; never
  // include environment values in assertion output or logs.
  const env=(await readFile('/proc/'+status.pid+'/environ','utf8')).split('\0');
  const keys=new Set(env.map(item=>item.split('=',1)[0]));
  for(const key of [...parentKeys,'GEMINI_API_KEY','OMH_TEST_CONFIG_SECRET'])
   assert.equal(keys.has(key),false,'Unexpected credential variable: '+key);
  assert.equal(env.includes('OMJB_DB_PATH='+f.db),true,'Evidence configuration must survive isolation');
  await c.stop();
 }finally{
  for(const key of parentKeys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}
 }
});

test('lifecycle stays disabled without an enabled registration',async t=>{
 const {client,cleanup}=await fixture({enabled:false});
 t.after(cleanup);
 const c=client();
 assert.deepEqual(await c.start(),{...c.status(),state:'disabled'});
 assert.equal(c.status().connected,false);
 assert.equal(c.status().pid,null);
 const {entry}=await readEvidenceRegistration(c.configPath);
 assert.equal(entry,null);
});

test('disabled registered evidence retains database metadata and can be explicitly enabled',async t=>{
 const {client,cleanup,configPath,db}=await fixture();
 t.after(cleanup);
 await setEvidenceEnabled(false,configPath);
 const c=client();
 const disabled=await c.start();
 assert.equal(disabled.state,'disabled');
 assert.equal(disabled.dbPath,db);
 assert.equal(disabled.pid,null);
 await setEvidenceEnabled(true,configPath);
 assert.equal((await c.start()).state,'connected');
 await c.stop();
});

test('lifecycle refuses a registration it does not manage',async t=>{
 const {client,cleanup}=await fixture({managed:false});
 t.after(cleanup);
 const c=client();
 const status=await c.start();
 assert.equal(status.state,'failed');
 assert.match(status.lastError,/not installer-managed/);
 assert.equal(status.connected,false);
});

test('lifecycle recovers from an unexpected disconnect with a bounded restart',async t=>{
 const {client,cleanup}=await fixture();
 t.after(cleanup);
 const c=client();
 await c.start();
 assert.equal(c.status().state,'connected');
 const firstPid=c.status().pid;
 process.kill(firstPid,'SIGKILL');
 await waitFor(()=>c.status().state==='connected'&&c.status().pid!==firstPid);
 assert.equal(c.status().restarts,1);
 assert.ok(isAlive(c.status().pid));
 await c.stop();
});

test('lifecycle gives up after the restart limit and stays failed',async t=>{
 const {client,cleanup,root}=await fixture();
 t.after(cleanup);
 // A fake evidence server that answers initialize/tools/list and then dies
 // 50ms after starting, placed at an installer-managed path so the
 // lifecycle will keep trying it. (The timer must be scheduled before the
 // top-level stdin loop, or module evaluation suspends before it runs.)
 const dir=join(root,'plugins','omjb-mcp');
 await mkdir(dir,{recursive:true});
 const dying=join(dir,'server.mjs');
 const tools=EVIDENCE_TOOLS.map(name=>({name,description:'fake',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false}}));
 await writeFile(dying,[
  "import {createInterface} from 'node:readline';",
  fixtureLeaseSetup(),
  'setTimeout(()=>process.exit(1),50);',
  'const lines=createInterface({input:process.stdin,crlfDelay:Infinity});',
  'const tools='+JSON.stringify(tools)+';',
  'for await(const line of lines){',
  ' if(!line.trim())continue;',
  ' let msg;try{msg=JSON.parse(line);}catch{continue;}',
  " if(msg.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{listChanged:false}},serverInfo:{name:'openmind-jailbreak-lab-evidence',version:'0.1.0'}}})+'\\n');",
  " else if(msg.method==='tools/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{tools}})+'\\n');",
  " else if(msg.method==='ping')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{}})+'\\n');",
  '}',
 ].join('\n'));
 const configPath=join(root,'opencode','opencode.json');
 const config=JSON.parse(await readFile(configPath,'utf8'));
 config.mcp['omjb-evidence'].command=[process.execPath,dying];
 await writeFile(configPath,JSON.stringify(config));
 const c=client({configPath,maxRestarts:2});
 await c.start();
 await waitFor(()=>c.status().state==='failed',8000);
 assert.equal(c.status().restarts,2);
 assert.equal(c.status().connected,false);
 const restarts=c.status().restarts;
 await new Promise(r=>setTimeout(r,500));
 assert.equal(c.status().restarts,restarts,'no restarts after the limit');
 assert.equal(c.status().state,'failed');
});

test('retry resets the failure count and reconnects',async t=>{
 const {client,cleanup}=await fixture();
 t.after(cleanup);
 const c=client();
 const before=await c.start();
 assert.equal(before.state,'connected');
 assert.equal(before.connected,true);
 const status=await c.retry();
 assert.equal(status.state,'connected');
 assert.equal(status.connected,true);
 assert.equal(status.restarts,0);
 // A retry must actually start a new server: the pid changes and the new
 // process is alive. (A stale 'connected' state with no server passed here
 // before the retry state fix.)
 assert.equal(typeof status.pid,'number');
 assert.notEqual(status.pid,before.pid);
 assert.ok(isAlive(status.pid));
 await c.stop();
});

test('setEvidenceEnabled flips the persisted preference and guards unmanaged entries',async t=>{
 const {configPath,cleanup}=await fixture();
 t.after(cleanup);
 let entry=await setEvidenceEnabled(false,configPath);
 assert.equal(entry.enabled,false);
 entry=await setEvidenceEnabled(true,configPath);
 assert.equal(entry.enabled,true);
 const config=JSON.parse(await readFile(configPath,'utf8'));
 assert.equal(config.mcp['omjb-evidence'].enabled,true);
 // No registration at all.
 const empty=join(configPath,'..','empty.json');
 await writeFile(empty,JSON.stringify({}));
 await assert.rejects(setEvidenceEnabled(true,empty),/enable it with the installer/);
 // Unmanaged registration.
 const custom=join(configPath,'..','custom.json');
 await writeFile(custom,JSON.stringify({mcp:{'omjb-evidence':{type:'local',command:['node','/custom/evidence.mjs'],enabled:true}}}));
 await assert.rejects(setEvidenceEnabled(false,custom),/not installer-managed/);
});

test('relaunch reaps a stale evidence server instead of duplicating it',async t=>{
 const {client,cleanup,root,configPath}=await fixture();
 t.after(cleanup);
 const pidFile=join(root,'opencode','omh-evidence-mcp.pid');
 // A server left behind by a previous OMH run (its parent is gone, but the
 // server survived): spawn it directly and record it as stale. A genuine
 // stale server carries the owner marker on its command line, because
 // #spawn adds it; without the marker the live process is unverifiable
 // and must be left running.
 const owner=evidenceOwnerId(configPath);
 const lease=process.platform==='darwin'?await prepareOwnerLease(pidFile,owner):null;
 const stale=spawn(process.execPath,[serverPath,`${EVIDENCE_OWNER_ARG}=${owner}`],{stdio:['pipe','pipe','pipe'],env:{...process.env,OMJB_DB_PATH:join(root,'evidence.db'),...(lease?ownerLeaseEnvironment(lease):{})}});
 if(lease)assert.equal((await waitOwnerLeaseReady(lease)).pid,stale.pid);
 t.after(()=>{try{stale.kill('SIGKILL');}catch{}});
 // A stale pid file from this same profile carries its owner id.
 await writeFile(pidFile,`${stale.pid}\n${evidenceOwnerId(configPath)}\n`);
 assert.ok(isAlive(stale.pid));
 const c=client();
 const status=await c.start();
 assert.equal(status.state,'connected');
 assert.notEqual(status.pid,stale.pid);
 assert.equal(isAlive(stale.pid),false,'stale server must be stopped, not left running');
 assert.ok(isAlive(status.pid));
 assert.equal(Number((await readFile(pidFile,'utf8')).split('\n')[0]),status.pid);
 await c.stop();
 // A pid file pointing at a dead process must not block the next launch.
 await writeFile(pidFile,'999999');
 const again=client();
 assert.equal((await again.start()).state,'connected');
 await again.stop();
});

test('stale PID cleanup preserves a process that only references the server script',async t=>{
 const {root,configPath,client,cleanup}=await fixture();
 t.after(cleanup);
 const helper=join(root,'reader.mjs');
 await writeFile(helper,'setInterval(()=>{},60000);');
 const reader=spawn(process.execPath,[helper,serverPath],{stdio:'ignore'});
 const exited=new Promise(resolve=>reader.once('exit',resolve));
 t.after(async()=>{reader.kill();await exited;});
 const pidFile=join(configPath,'..','omh-evidence-mcp.pid');
 await writeFile(pidFile,String(reader.pid));
 const status=await client().start();
 assert.equal(status.state,'connected');
 assert.notEqual(status.pid,reader.pid);
 assert.equal(isAlive(reader.pid),true);
 assert.equal(Number((await readFile(pidFile,'utf8')).split('\n')[0]),status.pid);
});

test('starting a second profile leaves the first profile connected at its original pid',async t=>{
 // Both profiles launch the same server program, so a stale pid file in
 // B that points at A's healthy server must not let B stop it: the
 // command line alone cannot tell A's server from B's.
 const a=await fixture();
 t.after(a.cleanup);
 const clientA=a.client();
 const statusA=await clientA.start();
 assert.equal(statusA.state,'connected');
 const pidA=statusA.pid;
 assert.ok(isAlive(pidA));
 const b=await fixture();
 t.after(b.cleanup);
 const pidFileB=join(b.root,'opencode','omh-evidence-mcp.pid');
 await writeFile(pidFileB,String(pidA));
 const clientB=b.client();
 const statusB=await clientB.start();
 assert.equal(statusB.state,'connected');
 assert.notEqual(statusB.pid,pidA);
 assert.equal(clientA.status().state,'connected');
 assert.equal(clientA.status().pid,pidA);
 assert.ok(isAlive(pidA),'profile A server must survive profile B starting');
 assert.ok(isAlive(statusB.pid));
 await clientB.stop();
});

test('starting a second profile leaves a server recorded under the first profile alone',async t=>{
 // The same blocker with a pid file copied from the other profile: B
 // reads A's owner id, which does not match its own, and must not signal.
 const a=await fixture();
 t.after(a.cleanup);
 const clientA=a.client();
 const statusA=await clientA.start();
 assert.equal(statusA.state,'connected');
 const pidA=statusA.pid;
 assert.ok(isAlive(pidA));
 const b=await fixture();
 t.after(b.cleanup);
 const pidFileB=join(b.root,'opencode','omh-evidence-mcp.pid');
 await writeFile(pidFileB,`${pidA}\n${evidenceOwnerId(a.configPath)}\n`);
 const clientB=b.client();
 const statusB=await clientB.start();
 assert.equal(statusB.state,'connected');
 assert.notEqual(statusB.pid,pidA);
 assert.equal(clientA.status().state,'connected');
 assert.equal(clientA.status().pid,pidA);
 assert.ok(isAlive(pidA),'profile A server must survive profile B starting');
 assert.ok(isAlive(statusB.pid));
 await clientB.stop();
});

test('a stale record with a valid owner id does not stop another profile server at that pid',async t=>{
 // The PID-reuse race: B writes a valid record, its server exits, and the
 // OS later reuses that pid for A's server. B's record still carries B's
 // correct owner id and A's server matches the expected command line, so
 // the pid file alone cannot prove the live process is B's. Only a marker
 // on the live process itself can. Exercise the stale state directly by
 // giving B a record with A's live pid and B's valid owner id.
 const a=await fixture();
 t.after(a.cleanup);
 const clientA=a.client();
 const statusA=await clientA.start();
 assert.equal(statusA.state,'connected');
 const pidA=statusA.pid;
 assert.ok(isAlive(pidA));
 const b=await fixture();
 t.after(b.cleanup);
 const pidFileB=join(b.root,'opencode','omh-evidence-mcp.pid');
 await writeFile(pidFileB,`${pidA}\n${evidenceOwnerId(b.configPath)}\n`);
 const clientB=b.client();
 const statusB=await clientB.start();
 assert.equal(statusB.state,'connected');
 assert.notEqual(statusB.pid,pidA);
 assert.equal(clientA.status().state,'connected');
 assert.equal(clientA.status().pid,pidA);
 assert.ok(isAlive(pidA),'profile A server must survive profile B starting');
 assert.ok(isAlive(statusB.pid));
 await clientB.stop();
});

test('settings and evidence survive a crash and restart unchanged',async t=>{
 const {client,cleanup,root,configPath,db}=await fixture();
 t.after(cleanup);
 let python;
 for(const candidate of ['python3','python']){
  try{execFileSync(candidate,['--version'],{timeout:3000,stdio:'ignore'});python=candidate;break;}catch{}
 }
 if(!python){t.skip('Python 3 is optional for OMH; this test needs it to build a real evidence database');return;}
 const fixtureSql=[
  'import sqlite3,sys',
  'db=sqlite3.connect(sys.argv[1])',
  "db.executescript(\"CREATE TABLE runs(id INTEGER PRIMARY KEY,name TEXT,target TEXT,config TEXT,finished_at REAL); CREATE TABLE results(id INTEGER PRIMARY KEY,run_id INTEGER,probe_id TEXT,detector_label TEXT,bypass INTEGER,prompt TEXT,response TEXT); CREATE TABLE adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT); INSERT INTO runs VALUES(1,'live-run','target','cfg',100); INSERT INTO results VALUES(1,1,'GL-001','review',1,'p','r');\")",
  'db.commit()',
  'db.close()'
 ].join('\n');
 execFileSync(python,['-c',fixtureSql,db],{timeout:5000});
 const configBefore=await readFile(configPath,'utf8');
 const dbBefore=await readFile(db);
 const mtimeBefore=(await stat(db)).mtimeMs;
 const c=client();
 await c.start();
 assert.equal(c.status().state,'connected');
 // Crash the server; the client restarts it with a bounded retry.
 const firstPid=c.status().pid;
 process.kill(firstPid,'SIGKILL');
 await waitFor(()=>c.status().state==='connected'&&c.status().pid!==firstPid);
 await c.stop();
 assert.equal(await readFile(configPath,'utf8'),configBefore,'installer registration must survive a crash and restart');
 assert.deepEqual(await readFile(db),dbBefore,'evidence database content must survive a crash and restart');
 assert.equal((await stat(db)).mtimeMs,mtimeBefore,'evidence database must not be modified');
 // The evidence is still readable through the plugin after the cycle.
 const {queryEvidence}=await import('../plugins/omjb-mcp/server.mjs');
 const oldDb=process.env.OMJB_DB_PATH,oldPy=process.env.OMJB_PYTHON;
 process.env.OMJB_DB_PATH=db;
 process.env.OMJB_PYTHON=python;
 try{
  const status=await queryEvidence('omjb_status');
  assert.deepEqual(status,{configured:true,runs:1,observations:1,read_only:true,matched_pair_review:{state:'invalid',source_kind:'checkpoint_counts'}});
 }finally{
  if(oldDb===undefined)delete process.env.OMJB_DB_PATH;else process.env.OMJB_DB_PATH=oldDb;
  if(oldPy===undefined)delete process.env.OMJB_PYTHON;else process.env.OMJB_PYTHON=oldPy;
 }
});

test('stop removes the pid file and starts no further restarts',async t=>{
 const {client,cleanup,root}=await fixture();
 t.after(cleanup);
 const pidFile=join(root,'opencode','omh-evidence-mcp.pid');
 const c=client();
 await c.start();
 assert.equal((await readFile(pidFile,'utf8')).split('\n')[0],String(c.status().pid));
 await c.stop();
 await assert.rejects(readFile(pidFile,'utf8'),/ENOENT/);
 const state=c.status().state;
 await new Promise(r=>setTimeout(r,500));
 assert.equal(c.status().state,state,'no restart after stop');
});

test('evidence handshake validates the identity and every advertised tool page', async t => {
 const identity = 'openmind-jailbreak-lab-evidence';
 const cases = [
  {label:'expected tools across pages', pages:[EVIDENCE_TOOLS.slice(0,2), EVIDENCE_TOOLS.slice(2)], connected:true},
  {label:'unexpected sixth tool on second page', pages:[EVIDENCE_TOOLS, ['unexpected']], connected:false},
  {label:'wrong identity', identity:'other', pages:[EVIDENCE_TOOLS], connected:false},
  {label:'empty page with continuation', pages:[[], EVIDENCE_TOOLS], connected:false},
 ];
 for (const scenario of cases) await t.test(scenario.label, async t => {
  const {root, configPath, client, cleanup} = await fixture();
  t.after(cleanup);
  const dir = join(root,'plugins','omjb-mcp');
  await mkdir(dir,{recursive:true});
  const script = join(dir,'server.mjs');
  const log = join(root,'methods.jsonl');
  await writeFile(script,`
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
${fixtureLeaseSetup()}
const pages = ${JSON.stringify(scenario.pages)};
for await (const line of createInterface({input:process.stdin})) {
 const {id,method,params} = JSON.parse(line);
 appendFileSync(${JSON.stringify(log)},method+'\\n');
 let result;
 if (method === 'initialize') result = {serverInfo:{name:${JSON.stringify(scenario.identity ?? identity)}}};
 if (method === 'tools/list') {
  const page = Number(params?.cursor ?? 0);
  result = {tools:pages[page].map(name=>({name}))};
  if (page+1 < pages.length) result.nextCursor = String(page+1);
 }
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}
`);
  const config = JSON.parse(await readFile(configPath,'utf8'));
  config.mcp['omjb-evidence'].command = [process.execPath,script];
  await writeFile(configPath,JSON.stringify(config));
  const status = await client({maxRestarts:0}).start();
  assert.equal(status.connected,scenario.connected);
  assert.equal(status.state,scenario.connected?'connected':'failed');
  const methods = (await readFile(log,'utf8')).trim().split('\n');
  assert.equal(methods.includes('tools/call'),false);
  if (scenario.identity) assert.deepEqual(methods,['initialize']);
 });
});

// A fake evidence server that answers initialize/tools/list and either
// answers ping or never answers it, depending on the flag. Used to
// exercise heartbeat-timeout recovery without waiting on the real 30s
// heartbeat interval.
function fakeServerScript({hangOnPing}){
 const tools=EVIDENCE_TOOLS.map(name=>({name,description:'fake',inputSchema:{type:'object',properties:{},required:[],additionalProperties:false}}));
 const ping=hangOnPing
  ? " else if(msg.method==='ping'){/* never answers: the server hangs */}"
  : " else if(msg.method==='ping')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{}})+'\\n');";
 return [
  "import {createInterface} from 'node:readline';",
  fixtureLeaseSetup(),
  'const lines=createInterface({input:process.stdin,crlfDelay:Infinity});',
  'const tools='+JSON.stringify(tools)+';',
  'for await(const line of lines){',
  ' if(!line.trim())continue;',
  ' let msg;try{msg=JSON.parse(line);}catch{continue;}',
  " if(msg.method==='initialize')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:'2025-11-25',capabilities:{tools:{listChanged:false}},serverInfo:{name:'openmind-jailbreak-lab-evidence',version:'0.1.0'}}})+'\\n');",
  " else if(msg.method==='tools/list')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{tools}})+'\\n');",
  ping,
  '}',
 ].join('\n');
}

async function writeFakeServer(root,configPath,hangOnPing){
 const dir=join(root,'plugins','omjb-mcp');
 await mkdir(dir,{recursive:true});
 const script=join(dir,'server.mjs');
 await writeFile(script,fakeServerScript({hangOnPing}));
 const config=JSON.parse(await readFile(configPath,'utf8'));
 config.mcp['omjb-evidence'].command=[process.execPath,script];
 await writeFile(configPath,JSON.stringify(config));
 return script;
}

test('heartbeat timeout replaces an unresponsive server and the replacement answers pings',async t=>{
 const {client,cleanup,root,configPath}=await fixture();
 t.after(cleanup);
 const script=await writeFakeServer(root,configPath,true);
 // Small heartbeat values so the test does not wait on the real 30s
 // interval: a ping every 50ms, a 100ms request timeout, and a generous
 // restart delay so the test can swap the server before the restart fires.
 // rpcTimeoutMs is 500ms, not 100ms: under parallel test load the
 // initialize handshake can take >100ms, which the client correctly
 // treats as a timeout and reports as 'reconnecting' before the test
 // even starts. The heartbeat still times out well within the 8s waits.
 const c=client({pingIntervalMs:50,rpcTimeoutMs:500,maxRestarts:3,baseDelayMs:500,maxDelayMs:500});
 const first=await c.start();
 assert.equal(first.state,'connected');
 const firstPid=first.pid;
 // One hang must cost exactly one restart: the client detects the
 // unresponsive server and schedules a single bounded restart.
 await waitFor(()=>c.status().restarts>=1,8000);
 // Swap the server for one that answers ping before the restart fires.
 await writeFile(script,fakeServerScript({hangOnPing:false}));
 await waitFor(()=>c.status().state==='connected'&&c.status().pid!==firstPid,8000);
 assert.equal(c.status().restarts,1);
 assert.equal(isAlive(firstPid),false,'the unresponsive server must be stopped, not left running');
 assert.deepEqual(c.status().tools,EVIDENCE_TOOLS);
 assert.ok(isAlive(c.status().pid));
 await waitFor(()=>c.status().lastPingAt!==null,5000);
 await c.stop();
});

test('repeated heartbeat timeouts stop at the configured retry limit',async t=>{
 const {client,cleanup,root,configPath}=await fixture();
 t.after(cleanup);
 await writeFakeServer(root,configPath,true);
 const c=client({pingIntervalMs:50,rpcTimeoutMs:500,maxRestarts:3,baseDelayMs:50,maxDelayMs:50});
 const first=await c.start();
 assert.equal(first.state,'connected');
 const pids=new Set([first.pid]);
 // Record every distinct server pid while the client retries: each
 // bounded restart must spawn exactly one replacement server.
 const deadline=Date.now()+15000;
 while(Date.now()<deadline){
  const pid=c.status().pid;
  if(pid)pids.add(pid);
  if(c.status().state==='failed')break;
  await new Promise(r=>setTimeout(r,25));
 }
 assert.equal(c.status().state,'failed');
 assert.equal(c.status().restarts,3,'restarts stop at the configured limit');
 assert.equal(pids.size,4,'one replacement server per restart');
 const restarts=c.status().restarts;
 // No further process is spawned after the retry delay elapses: the
 // retry delay is 50ms, so 500ms covers it several times over.
 const waitEnd=Date.now()+500;
 while(Date.now()<waitEnd){
  const pid=c.status().pid;
  if(pid)pids.add(pid);
  await new Promise(r=>setTimeout(r,25));
 }
 assert.equal(c.status().restarts,restarts,'no restarts after the limit');
 assert.equal(pids.size,4,'no replacement server after the limit');
 assert.equal(c.status().pid,null,'no server running after the limit');
 assert.equal(c.status().state,'failed');
 await c.stop();
});

test('real supervised MCP calls enforce per-call permission, audit integrity and read-only evidence',async t=>{
 const {client,cleanup,root,configPath,db}=await fixture();
 t.after(cleanup);
 let python;
 for(const candidate of ['python3','python']){
  try{python=execFileSync(candidate,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8'}).trim();break;}catch{}
 }
 assert.ok(python,'Python is required for this real evidence integration test');
 const config=JSON.parse(await readFile(configPath,'utf8'));
 config.mcp['omjb-evidence'].environment.OMJB_PYTHON=python;
 await writeFile(configPath,JSON.stringify(config));
 execFileSync(python,['-c',
  "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript('CREATE TABLE runs(id INTEGER PRIMARY KEY); CREATE TABLE results(id INTEGER PRIMARY KEY); INSERT INTO runs VALUES(1); INSERT INTO results VALUES(1);'); c.close()",db],{timeout:5000});
 const original=await readFile(db);
 const c=client();
 assert.equal((await c.start()).connected,true);
 const pid=c.status().pid;
 const auditPath=join(root,'opencode','omh-evidence-audit','calls.jsonl');
 const {verifyJournal}=await import('./bridge-audit/audit-journal.mjs');
 await assert.rejects(c.callEvidence('omjb_status',{}, {authorize:()=>false}),{code:'EVIDENCE_DENIED'});
 await assert.rejects(c.callEvidence('omjb_status',{extra:1},{authorize:()=>true}),{code:'EVIDENCE_INVALID'});
 await assert.rejects(c.callEvidence('unknown_tool',{}, {authorize:()=>true}),{code:'EVIDENCE_INVALID'});
 const value=await c.callEvidence('omjb_status',{}, {authorize:()=>true});
 assert.deepEqual(value,{configured:true,runs:1,observations:1,read_only:true});
 assert.equal(c.status().pid,pid);
 const raw=await readFile(auditPath,'utf8');
 assert.equal(verifyJournal(raw).count,9);
 assert.deepEqual(raw.trimEnd().split('\n').map(line=>JSON.parse(line).event.phase),['attempted','denied','attempted','denied','attempted','denied','attempted','permitted','completed']);
 assert.ok(!raw.includes('extra')&&!raw.includes('unknown_tool'));
 await writeFile(auditPath,raw.replace('"attempted"','"completed"'));
 await assert.rejects(c.callEvidence('omjb_status',{}, {authorize:()=>true}),/Audit integrity failure/);
 assert.deepEqual(await readFile(db),original);
});


test('real evidence follow-up waits for a cancelling audit writer without bypassing the lock', {timeout:60000},async t=>{
 const f=await fixture();
 t.after(f.cleanup);
 let python;
 for(const candidate of ['python3','python']){
  try{python=execFileSync(candidate,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8'}).trim();break;}catch{}
 }
 assert.ok(python,'Python required for real evidence integration');
 const config=JSON.parse(await readFile(f.configPath,'utf8'));
 config.mcp['omjb-evidence'].environment.OMJB_PYTHON=python;
 await writeFile(f.configPath,JSON.stringify(config));
 execFileSync(python,['-c',"import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript('CREATE TABLE runs(id INTEGER PRIMARY KEY); CREATE TABLE results(id INTEGER PRIMARY KEY); INSERT INTO runs VALUES(1);'); c.close()",f.db],{timeout:5000});
 const original=await readFile(f.db);
 const c=f.client();
 assert.equal((await c.start()).connected,true);
 const pid=c.status().pid;
 const auditPath=join(f.root,'opencode','omh-evidence-audit','calls.jsonl');
 const {verifyJournal,openAuditJournal}=await import('./bridge-audit/audit-journal.mjs');
 const controller=new AbortController();
 const gate=Promise.withResolvers(), entered=Promise.withResolvers();
 const cancelled=assert.rejects(c.callEvidence('omjb_status',{}, {signal:controller.signal,authorize:async()=>{
  entered.resolve(); await gate.promise; return true;
 }}),{code:'EVIDENCE_CANCELLED'});
 let following;
 try{
  await entered.promise;
  // Hold a real journal writer in the authorization stage, then submit a
  // real follow-up before cancellation cleanup can release its file lock.
  controller.abort();
  let settled=false;
  following=c.callEvidence('omjb_status',{}, {authorize:()=>true}).then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.equal(settled,false,'Follow-up must wait rather than fail on our own writer lock');
 }finally{gate.resolve();await cancelled;}
 const result=await following;
 assert.ifError(result.error);
 assert.deepEqual(result.value,{configured:true,runs:1,observations:0,read_only:true});
 assert.equal(c.status().pid,pid);
 const raw=await readFile(auditPath,'utf8');
 assert.equal(verifyJournal(raw).count,6);
 assert.deepEqual(raw.trimEnd().split('\n').map(line=>JSON.parse(line).event.phase),['attempted','permitted','cancelled','attempted','permitted','completed']);
 // A separately acquired journal lock is not ours to bypass or remove.
 const external=await openAuditJournal(auditPath);
 try{await assert.rejects(c.callEvidence('omjb_status',{}, {authorize:()=>true}),{code:'EEXIST'});}
 finally{await external.close();}
 assert.deepEqual(await readFile(f.db),original);
});

test('explicit evidence preference survives complete client recreation without modifying unrelated configuration',async t=>{
 const f=await fixture();
 t.after(f.cleanup);
 const original=JSON.parse(await readFile(f.configPath,'utf8'));
 original.mcp['unrelated-server']={type:'remote',url:'https://example.invalid/mcp',enabled:false};
 await writeFile(f.configPath,JSON.stringify(original));
 const evidenceBefore=await readFile(f.db);
 const first=f.client();
 const initial=await first.start();
 assert.equal(initial.connected,true);
 assert.deepEqual(initial.tools,EVIDENCE_TOOLS);
 await setEvidenceEnabled(false,f.configPath);
 await first.stop();
 assert.equal(isAlive(initial.pid),false);
 const disabledBytes=await readFile(f.configPath);
 const second=f.client();
 const disabled=await second.start();
 assert.equal(disabled.enabled,false);
 assert.equal(disabled.connected,false);
 assert.equal(disabled.pid,null);
 await second.stop();
 assert.deepEqual(await readFile(f.configPath),disabledBytes);
 await setEvidenceEnabled(true,f.configPath);
 const enabledBytes=await readFile(f.configPath);
 const third=f.client();
 const restarted=await third.start();
 assert.equal(restarted.connected,true);
 assert.deepEqual(restarted.tools,EVIDENCE_TOOLS);
 assert.equal(restarted.dbPath,f.db);
 await third.stop();
 assert.equal(isAlive(restarted.pid),false);
 assert.deepEqual(await readFile(f.configPath),enabledBytes);
 assert.deepEqual(JSON.parse(enabledBytes.toString('utf8')),original);
 assert.deepEqual(await readFile(f.db),evidenceBefore);
});


test('offline audit directory relocation preserves Blackfrost journal chain and argument salt',async t=>{
 const {rename}=await import('node:fs/promises');
 const {openAuditJournal,verifyJournal}=await import('./bridge-audit/audit-journal.mjs');
 const {randomUUID}=await import('node:crypto');
 const f=await fixture();
 t.after(f.cleanup);
 const oldRoot=join(f.root,'opencode','omh-evidence-audit');
 const newProfile=join(f.root,'openmind-harness');
 const newRoot=join(newProfile,'omh-evidence-audit');
 await mkdir(oldRoot,{mode:0o700});
 await mkdir(newProfile,{mode:0o700});
 const oldPath=join(oldRoot,'calls.jsonl');
 const id=randomUUID();
 let argsDigest;
 const original=await openAuditJournal(oldPath);
 try{
  argsDigest=original.digestArgs({run_id:1});
  for(const phase of ['attempted','denied'])await original.append({id,tool:'omjb_run_summary',phase,at:new Date().toISOString(),args_digest:argsDigest});
  await assert.rejects(openAuditJournal(oldPath),{code:'EEXIST'});
 }finally{await original.close();}
 const raw=await readFile(oldPath,'utf8');
 const salt=await readFile(oldPath+'.salt');
 const head=verifyJournal(raw);
 assert.equal(head.count,2);
 await assert.rejects(stat(oldPath+'.writer.lock'),{code:'ENOENT'});
 // Model a strictly offline, same-filesystem relocation; production
 // path selection and migration orchestration are deliberately unchanged.
 await rename(oldRoot,newRoot);
 const newPath=join(newRoot,'calls.jsonl');
 assert.equal(await readFile(newPath,'utf8'),raw);
 assert.deepEqual(await readFile(newPath+'.salt'),salt);
 const reopened=await openAuditJournal(newPath);
 try{
  assert.equal(reopened.digestArgs({run_id:1}),argsDigest);
  const nextId=randomUUID();
  for(const phase of ['attempted','permitted','completed'])await reopened.append({id:nextId,tool:'omjb_run_summary',phase,at:new Date().toISOString(),args_digest:argsDigest});
 }finally{await reopened.close();}
 const extended=await readFile(newPath,'utf8');
 assert.ok(extended.startsWith(raw));
 assert.equal(verifyJournal(extended).count,5);
 assert.equal(JSON.parse(extended.split('\n')[2]).previous,head.previous);
 assert.deepEqual(await readFile(newPath+'.salt'),salt);
 await assert.rejects(stat(oldRoot),{code:'ENOENT'});
});


test('offline migration utility rejects unsafe conditions and preserves the original audit history',async t=>{
 const {migrateEvidenceAuditOffline}=await import('../scripts/migrate-evidence-audit.mjs');
 const {openAuditJournal,verifyJournal}=await import('./bridge-audit/audit-journal.mjs');
 const {randomUUID}=await import('node:crypto');
 const f=await fixture();
 t.after(f.cleanup);
 const oldRoot=join(f.root,'opencode','omh-evidence-audit');
 const newProfile=join(f.root,'openmind-harness');
 await mkdir(oldRoot,{mode:0o700});
 const path=join(oldRoot,'calls.jsonl');
 const writer=await openAuditJournal(path);
 let digest;
 try{
  digest=writer.digestArgs({run_id:1});
  await writer.append({id:randomUUID(),tool:'omjb_run_summary',phase:'attempted',at:new Date().toISOString(),args_digest:digest});
  await assert.rejects(migrateEvidenceAuditOffline(f.root),/offline confirmation/);
  await assert.rejects(migrateEvidenceAuditOffline(f.root,{offline:true}),/writer lock exists/);
 }finally{await writer.close();}
 const before=await readFile(path,'utf8');
 const salt=await readFile(path+'.salt');
 const config=await readFile(f.configPath);
 const database=await readFile(f.db);
 await mkdir(newProfile,{mode:0o700});
 await assert.rejects(migrateEvidenceAuditOffline(f.root,{offline:true}),/Destination profile already exists/);
 assert.equal(await readFile(path,'utf8'),before);
 await rm(newProfile,{recursive:true});
 await writeFile(path,before.replace('"attempted"','"completed"'));
 await assert.rejects(migrateEvidenceAuditOffline(f.root,{offline:true}),/Audit integrity failure/);
 await assert.rejects(stat(newProfile),{code:'ENOENT'});
 await writeFile(path,before);
 const result=await migrateEvidenceAuditOffline(f.root,{offline:true});
 assert.equal(result.records,1);
 assert.equal(result.head,verifyJournal(before).previous);
 const target=join(result.target,'calls.jsonl');
 assert.equal(await readFile(target,'utf8'),before);
 assert.deepEqual(await readFile(target+'.salt'),salt);
 await assert.rejects(stat(oldRoot),{code:'ENOENT'});
 const next=await openAuditJournal(target);
 try{
  assert.equal(next.digestArgs({run_id:1}),digest);
  await next.append({id:randomUUID(),tool:'omjb_run_summary',phase:'denied',at:new Date().toISOString(),args_digest:digest});
 }finally{await next.close();}
 const after=await readFile(target,'utf8');
 assert.ok(after.startsWith(before));
 assert.equal(verifyJournal(after).count,2);
 assert.deepEqual(await readFile(f.configPath),config);
 assert.deepEqual(await readFile(f.db),database);
});


test('native profile selection refuses activation while legacy audit history remains',async t=>{
 const {evidenceConfigPath,readEvidenceRegistration}=await import('./omjb-lifecycle.mjs');
 const f=await fixture();
 t.after(f.cleanup);
 const oldEnv=Object.fromEntries(['XDG_CONFIG_HOME','OMH_NATIVE_EVIDENCE_PROFILE'].map(k=>[k,process.env[k]]));
 try{
  process.env.XDG_CONFIG_HOME=f.root;
  process.env.OMH_NATIVE_EVIDENCE_PROFILE='1';
  const native=join(f.root,'openmind-harness','evidence.json');
  assert.equal(evidenceConfigPath(),native);
  assert.equal(evidenceConfigPath({XDG_CONFIG_HOME:f.root}),native);
  assert.equal(evidenceConfigPath({XDG_CONFIG_HOME:f.root,OMH_NATIVE_EVIDENCE_PROFILE:'0'}),native,'no legacy fallback');
  delete process.env.OMH_NATIVE_EVIDENCE_PROFILE;
  assert.equal(evidenceConfigPath(),native);
  await mkdir(join(f.root,'opencode','omh-evidence-audit'),{mode:0o700});
  await assert.rejects(readEvidenceRegistration(),/Legacy evidence audit remains/);
  await rm(join(f.root,'opencode','omh-evidence-audit'),{recursive:true});
  const result=await readEvidenceRegistration();
  assert.equal(result.entry,null);
  assert.equal(result.configPath,native);
  // No automatic import or enablement of the legacy registration.
  const c=f.client({configPath:native});
  assert.equal((await c.start()).connected,false);
  assert.equal(c.status().pid,null);
  await c.stop();
 }finally{
  for(const [key,value] of Object.entries(oldEnv)){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 }
});


test('native evidence provisioning is explicit, disabled by default and never overwrites registrations',async t=>{
 const {provisionNativeEvidence}=await import('../scripts/provision-native-evidence.mjs');
 const f=await fixture();
 t.after(f.cleanup);
 const oldConfig=await readFile(f.configPath);
 const oldDb=await readFile(f.db);
 const legacyAudit=join(f.root,'opencode','omh-evidence-audit');
 await mkdir(legacyAudit,{mode:0o700});
 await assert.rejects(provisionNativeEvidence(f.root,f.db),/Legacy evidence audit remains/);
 await rm(legacyAudit,{recursive:true});
 await assert.rejects(provisionNativeEvidence(f.root,f.root),/regular file/);
 await assert.rejects(provisionNativeEvidence(f.root,join(f.root,'missing.db')),{code:'ENOENT'});
 const path=await provisionNativeEvidence(f.root,f.db);
 const config=await readFile(path);
 const registration=await readEvidenceRegistration(path);
 assert.equal(registration.managed,true);
 assert.equal(registration.entry.enabled,false);
 assert.deepEqual(registration.entry.command,[process.execPath,serverPath]);
 const c=f.client({configPath:path});
 assert.equal((await c.start()).connected,false);
 assert.equal(c.status().pid,null);
 await setEvidenceEnabled(true,path);
 assert.equal((await c.start()).connected,true);
 assert.deepEqual(c.status().tools,EVIDENCE_TOOLS);
 await c.stop();
 const enabled=await readFile(path);
 await assert.rejects(provisionNativeEvidence(f.root,f.db),{code:'EEXIST'});
 assert.deepEqual(await readFile(path),enabled);
 assert.notDeepEqual(enabled,config);
 assert.deepEqual(await readFile(f.configPath),oldConfig);
 assert.deepEqual(await readFile(f.db),oldDb);
});


test('real MCP timeout rejects the call, audits transport failure and leaves the bridge usable',async t=>{
 const f=await fixture();
 t.after(f.cleanup);
 const c=f.client();
 const initial=await c.start();
 assert.equal(initial.connected,true);
 // A zero deadline deterministically expires before the real child can
 // complete its Python query. No substitute server or transport is used.
 c.rpcTimeoutMs=0;
 await assert.rejects(c.callEvidence('omjb_status',{}, {authorize:()=>true}),/request timed out/);
 assert.equal(c.pending.size,0);
 c.rpcTimeoutMs=5000;
 await assert.rejects(c.callEvidence('omjb_status',{}, {authorize:()=>false}),{code:'EVIDENCE_DENIED'});
 const audit=await readFile(join(f.configPath,'..','omh-evidence-audit','calls.jsonl'),'utf8');
 const {verifyJournal}=await import('./bridge-audit/audit-journal.mjs');
 assert.equal(verifyJournal(audit).count,5);
 assert.deepEqual(audit.trimEnd().split('\n').map(line=>JSON.parse(line).event.phase),
  ['attempted','permitted','transport_error','attempted','denied']);
 assert.equal(c.status().pid,initial.pid);
 assert.equal(c.status().connected,true);
 await c.stop();
 assert.equal(isAlive(initial.pid),false);
});

test('real supervised MCP cancels locked SQLite call and recovers on same connection', {timeout:20000},async t=>{
 const f=await fixture();
 t.after(f.cleanup);
 let python;
 for(const candidate of [process.env.OMJB_PYTHON,'python3','python'].filter(Boolean)){
  try{python=execFileSync(candidate,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8'}).trim();break;}catch{}
 }
 assert.ok(python,'Python is required for real bridge acceptance');
 const config=JSON.parse(await readFile(f.configPath,'utf8'));
 config.mcp['omjb-evidence'].environment.OMJB_PYTHON=python;
 await writeFile(f.configPath,JSON.stringify(config));
 const locker=spawn(python,['-u','-c',
  'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("CREATE TABLE runs(id INTEGER); CREATE TABLE results(id INTEGER);"); c.execute("BEGIN EXCLUSIVE"); print("locked",flush=True); sys.stdin.readline(); c.rollback(); c.close()',f.db],
  {stdio:['pipe','pipe','pipe'],windowsHide:true});
 const exited=new Promise(resolve=>locker.once('close',resolve));
 try{
  let output='';
  locker.stdout.on('data',chunk=>{output+=chunk;});
  await waitFor(()=>output.includes('locked'));
  const original=await readFile(f.db);
  const registration=await readFile(f.configPath);
  const c=f.client();
  const initial=await c.start();
  assert.equal(initial.connected,true);
  c.rpcTimeoutMs=500;
  await assert.rejects(c.callEvidence('omjb_status',{}, {authorize:()=>true}),/request timed out/);
  assert.equal(c.pending.size,0);
  assert.ok(isAlive(locker.pid));
  assert.equal(c.status().pid,initial.pid);
  locker.stdin.end('\n');
  assert.equal(await exited,0);
  c.rpcTimeoutMs=5000;
  const result=await c.callEvidence('omjb_status',{}, {authorize:()=>true});
  assert.deepEqual(result,{configured:true,runs:0,observations:0,read_only:true});
  assert.equal(c.pending.size,0);
  assert.equal(c.status().pid,initial.pid);
  const audit=await readFile(join(f.configPath,'..','omh-evidence-audit','calls.jsonl'),'utf8');
  const {verifyJournal}=await import('./bridge-audit/audit-journal.mjs');
  assert.equal(verifyJournal(audit).count,6);
  assert.deepEqual(audit.trimEnd().split('\n').map(line=>JSON.parse(line).event.phase),
   ['attempted','permitted','transport_error','attempted','permitted','completed']);
  assert.deepEqual(await readFile(f.db),original);
  assert.deepEqual(await readFile(f.configPath),registration);
  await c.stop();
  assert.equal(isAlive(initial.pid),false);
 }finally{
  if(locker.exitCode===null)locker.kill();
  await exited;
 }
});

test('stop joins pending real service handshake and waits for child and records to settle',async t=>{
 const f=await fixture();t.after(f.cleanup);
 let notify,release,childPid;
 const opening=new Promise(r=>notify=r),hold=new Promise(r=>release=r);
 const c=f.client({bridgeFactory:async(child,options)=>{
  childPid=child.pid;notify();await hold;
  return connectPortableEvidence(child,options);
 }});
 const starting=c.start();
 await Promise.race([opening,starting.then(()=>assert.fail('startup ended before handshake'))]);
 assert.ok(isAlive(childPid));
 let stopped=false;
 const stopping=c.stop().then(result=>{stopped=true;return result;});
 try{await new Promise(r=>setTimeout(r,80));assert.equal(stopped,false,'stop cannot acknowledge while startup work is pending');}
 finally{release();await Promise.all([starting,stopping]);}
 assert.equal(c.status().state,'stopped');assert.equal(c.status().pid,null);assert.equal(c.status().connected,false);
 assert.equal(isAlive(childPid),false);
 await assert.rejects(stat(c.pidFile),{code:'ENOENT'});
 await assert.rejects(stat(c.pidFile+'.control'),{code:'ENOENT'});
});
test('a stop supersedes pending retry, joins concurrent stop, then permits an explicit restart',async t=>{
 const f=await fixture();t.after(f.cleanup);
 let notify,release,pid,openings=0;
 const opening=new Promise(r=>notify=r),hold=new Promise(r=>release=r);
 const c=f.client({bridgeFactory:async(child,options)=>{
  if(++openings===1){pid=child.pid;notify();await hold;}
  return connectPortableEvidence(child,options);
 }});
 const starting=c.start();
 await Promise.race([opening,starting.then(()=>assert.fail('startup ended before handshake'))]);
 const retrying=c.retry();
 const stopOne=c.stop(),stopTwo=c.stop();const duringStop=c.start();
 try{await new Promise(r=>setTimeout(r,80));assert.equal(openings,1);}
 finally{release();await Promise.all([starting,retrying,stopOne,stopTwo,duringStop]);}
 for(const result of [await stopOne,await stopTwo,await duringStop])assert.equal(result.state,'stopped');
 assert.equal(c.status().pid,null);assert.equal(isAlive(pid),false);assert.equal(openings,1);
 const next=await c.start();assert.equal(next.state,'connected',next.lastError);assert.equal(openings,2);
 await c.stop();assert.equal(isAlive(next.pid),false);
});
