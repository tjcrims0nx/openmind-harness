import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,mkdir,readdir,stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MemoryStore} from './memory.mjs';
import {TaskQueue} from './task-queue.mjs';
import {TraceJournal} from './trace-journal.mjs';
import {quarantineCorruptFile} from './state-recovery.mjs';
import {readHeartbeat} from './runtime-health.mjs';
import {readState} from '../scripts/omh-dashboard.mjs';
import {acquireDaemonLock} from './daemon-lock.mjs';

const dir=async(fn)=>{const d=await mkdtemp(join(tmpdir(),'omh-blockers-'));try{return await fn(d);}finally{await rm(d,{recursive:true,force:true});}};

// --- Blocker 2: operational read errors must not be treated as corruption ---
test('blocker 2: a store path that is a directory (EISDIR) is an operational error, not corruption',()=>dir(async d=>{
 const file=join(d,'memory.json');
 await mkdir(file);
 const store=new MemoryStore(file);
 await assert.rejects(store.load(),/unreadable|operational|EISDIR/i);
 // The directory must NOT have been renamed aside as "corrupt".
 assert.equal((await stat(file)).isDirectory(),true);
 const names=await readdir(d);
 assert.equal(names.filter(n=>n.includes('.corrupt-')).length,0);
}));
test('blocker 2: corrupt JSON still quarantines, and a shape-invalid store still quarantines',()=>dir(async d=>{
 const file=join(d,'memory.json');
 await writeFile(file,'{"broken": ');
 const store=await new MemoryStore(file).load();
 assert.deepEqual(store.list(),[]);
 const names=await readdir(d);
 assert.equal(names.filter(n=>n.startsWith('memory.json.corrupt-')).length,1);
 const file2=join(d,'memory2.json');
 await writeFile(file2,JSON.stringify({version:99,entries:[]}));
 const store2=await new MemoryStore(file2).load();
 assert.deepEqual(store2.list(),[]);
 assert.equal((await readdir(d)).filter(n=>n.startsWith('memory2.json.corrupt-')).length,1);
}));
test('blocker 2: TaskQueue with a directory path is an operational error, not corruption',()=>dir(async d=>{
 const file=join(d,'tasks.json');
 await mkdir(file);
 const q=new TaskQueue(file,{});
 await assert.rejects(q.load(),/unreadable|operational|EISDIR/i);
 assert.equal((await stat(file)).isDirectory(),true);
 assert.equal((await readdir(d)).filter(n=>n.includes('.corrupt-')).length,0);
}));

// --- Blocker 3: quarantine must not move a newly repaired, valid file ---
test('blocker 3: quarantine re-validates before renaming — a repaired file is not moved',()=>dir(async d=>{
 const file=join(d,'memory.json');
 const corrupt='{"broken": ';
 await writeFile(file,corrupt);
 // The file is repaired (valid content) before the quarantine decision
 // is acted on. A quarantine that does not re-validate moves the good file.
 const valid=JSON.stringify({version:1,entries:[{id:'kept',scope:'project',title:'Kept',content:'x'}]});
 await writeFile(file,valid);
 // quarantineCorruptFile with the bytes it originally saw must refuse
 // when the current bytes no longer match those corrupt bytes.
 const dest=await quarantineCorruptFile(file,corrupt);
 assert.equal(dest,null);
 assert.equal(await readFile(file,'utf8'),valid);
 assert.equal((await readdir(d)).filter(n=>n.includes('.corrupt-')).length,0);
 // And a genuinely still-corrupt file is still quarantined.
 await writeFile(file,corrupt);
 const dest2=await quarantineCorruptFile(file,corrupt);
 assert.ok(dest2);
 assert.equal(await readFile(dest2,'utf8'),corrupt);
 await assert.rejects(readFile(file),{code:'ENOENT'});
}));
test('blocker 3: a concurrent repair is not lost by a racing load',()=>dir(async d=>{
 const file=join(d,'memory.json');
 const corrupt='{"broken": ';
 await writeFile(file,corrupt);
 const valid=JSON.stringify({version:1,entries:[{id:'kept',scope:'project',title:'Kept',content:'x'}]});
 // Two actors race: a load deciding the file is corrupt, and a repair
 // writing a valid file. Run the race repeatedly; the valid repair must
 // never end up quarantined as if it were corrupt.
 for(let i=0;i<10;i++){
  await writeFile(file,corrupt);
  const loadP=new MemoryStore(file).load();
  // Repair as a real state write: a store transaction, which holds the
  // store lock. A load that holds the lock cannot quarantine the file
  // the transaction writes; a load that does not hold the lock can.
  const repairP=new MemoryStore(file).add({scope:'project',title:'Kept',content:'x',approved:true});
  await Promise.allSettled([loadP,repairP]);
  const names=await readdir(d);
  for(const n of names.filter(x=>x.includes('.corrupt-'))){
   const bytes=await readFile(join(d,n),'utf8');
   let parsed=null;
   try{parsed=JSON.parse(bytes);}catch{}
   const kept=Boolean(parsed&&Array.isArray(parsed.entries)&&parsed.entries.some(e=>e.title==='Kept'));
   assert.equal(kept,false,'a valid repaired file was quarantined as corrupt');
   await rm(join(d,n));
  }
  // After the race the store is either empty (load won, corrupt file
  // quarantined, repair had not yet written) or holds the repaired entry
  // (repair won) — never lost.
  const after=await new MemoryStore(file).load();
  assert.ok(after.list().length===0||after.list().some(e=>e.title==='Kept'));
 }
}));

// --- Blocker 4: corrupt audit entries are preserved and reported ---
test('blocker 4: trace journal reports degraded audit integrity and preserves the corrupt lines',()=>dir(async d=>{
 const file=join(d,'audit.jsonl');
 const good1=JSON.stringify({at:'2026-01-01T00:00:00.000Z',type:'task.queued',fields:{id:'a'}});
 const good2=JSON.stringify({at:'2026-01-01T00:01:00.000Z',type:'task.finished',fields:{id:'b'}});
 await writeFile(file,good1+'\n{broken line\n'+good2+'\n');
 const journal=new TraceJournal(file);
 const entries=await journal.read({limit:100});
 assert.equal(entries.length,2);
 // The corrupt line must be reported, not silently dropped.
 const integrity=typeof journal.auditIntegrity==='function'?journal.auditIntegrity():journal.integrity;
 assert.ok(integrity,'read() must expose audit integrity');
 assert.equal(integrity.degraded,true);
 assert.equal(integrity.skipped,1);
 assert.ok(Array.isArray(integrity.skippedLines),'corrupt lines must be preserved in the integrity report');
 assert.equal(integrity.skippedLines.length,1);
 assert.match(integrity.skippedLines[0],/broken line/);
 // The file itself is untouched: the evidence is still on disk.
 assert.equal(await readFile(file,'utf8'),good1+'\n{broken line\n'+good2+'\n');
 // A clean journal is not degraded.
 const clean=new TraceJournal(join(d,'clean.jsonl'));
 await writeFile(join(d,'clean.jsonl'),good1+'\n');
 await clean.read();
 const cleanIntegrity=typeof clean.auditIntegrity==='function'?clean.auditIntegrity():clean.integrity;
 assert.equal(cleanIntegrity.degraded,false);
 assert.equal(cleanIntegrity.skipped,0);
}));

// --- Blocker 5: dashboard must warn after quarantine, not report healthy ---
test('blocker 5: readState reports quarantined stores instead of a healthy empty queue',()=>dir(async d=>{
 const state=join(d,'state');
 await mkdir(state,{recursive:true});
 await writeFile(join(state,'tasks.json'),'{"tasks": [broken');
 const before=await readState(state);
 assert.equal(before.tasks.length,0);
 assert.ok(before.recovery,'readState must expose recovery state');
 assert.ok(Array.isArray(before.recovery.quarantined));
 assert.ok(before.recovery.quarantined.includes('tasks.json'));
 // The warning persists on a later read: the quarantined file is still
 // on disk, so a refresh must not silently return to "healthy".
 const after=await readState(state);
 assert.ok(after.recovery.quarantined.includes('tasks.json'));
}));

// --- Blocker 6: recovery diagnostics must not expose absolute paths ---
test('blocker 6: quarantine diagnostics contain no absolute filesystem path',()=>dir(async d=>{
 const file=join(d,'memory.json');
 await writeFile(file,'{"broken": ');
 let stderr='';
 const orig=process.stderr.write.bind(process.stderr);
 process.stderr.write=(chunk,...rest)=>{stderr+=String(chunk);return orig(chunk,...rest);};
 try{await quarantineCorruptFile(file);}
 finally{process.stderr.write=orig;}
 assert.ok(stderr.length>0,'quarantine must still log a diagnostic');
 assert.ok(!stderr.includes(d),'diagnostic exposed absolute path: '+stderr);
 assert.ok(stderr.includes('memory.json'),'diagnostic must still name the store');
}));

test('a lock appearing just before publication is preserved',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 await writeFile(lock,JSON.stringify({pid:await deadPid()}));
 const live=JSON.stringify({pid:process.pid});
 await assert.rejects(acquireDaemonLock(lock,{onBeforePublish:()=>writeFile(lock,live)}),/already locked/);
 assert.equal(await readFile(lock,'utf8'),live);
 assert.deepEqual(await readdir(d),['daemon.lock']);
}));

test('a hard-link error never replaces the destination with a rename',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 const live=JSON.stringify({pid:process.pid});
 await assert.rejects(acquireDaemonLock(lock,{publishLink:async(source,destination)=>{
  assert.equal(JSON.parse(await readFile(source,'utf8')).pid,process.pid);
  await writeFile(destination,live);
  throw Object.assign(new Error('Hard links unavailable'),{code:'EPERM'});
 }}),{code:'EPERM'});
 assert.equal(await readFile(lock,'utf8'),live);
}));

test('a delayed abandoned-gate contender preserves the replacement owner',{timeout:10000},()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 const gate=lock+'.acquire.d';
 await mkdir(gate);
 await writeFile(join(gate,'owner-'+await deadPid()+'-00000000-0000-4000-8000-000000000000'),'');
 let observed, resume;
 const inspected=new Promise(resolve=>{observed=resolve;});
 const paused=new Promise(resolve=>{resume=resolve;});
 const delayed=assert.rejects(acquireDaemonLock(lock,{retries:10,delayMs:1,onAbandonedGate:async()=>{
  observed();
  await paused;
 }}),/recovery in progress/);
 try{
  await inspected;
  await acquireDaemonLock(lock,{onBeforePublish:async()=>{
   const marker=await readdir(gate);
   resume();
   await delayed;
   assert.deepEqual(await readdir(gate),marker);
   await assert.rejects(readFile(lock),{code:'ENOENT'});
  }});
  assert.equal(JSON.parse(await readFile(lock,'utf8')).pid,process.pid);
 }finally{
  resume();
  await delayed;
 }
}));

test('an empty abandoned gate can recover and unknown daemon owners still block',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 await mkdir(lock+'.acquire.d');
 await writeFile(lock,'{broken');
 await assert.rejects(acquireDaemonLock(lock),/already locked/);
 assert.equal(await readFile(lock,'utf8'),'{broken');
 await rm(lock);
 await acquireDaemonLock(lock);
 assert.equal(JSON.parse(await readFile(lock,'utf8')).pid,process.pid);
}));

test('an abandoned gate with a stray entry still recovers the dead owner',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 const gate=lock+'.acquire.d';
 await mkdir(gate);
 await writeFile(join(gate,'owner-'+await deadPid()+'-00000000-0000-4000-8000-000000000000'),'');
 // A stray file in the gate directory (left by a filesystem tool, an
 // operator, or a previous version) must not wedge the daemon: the dead
 // owner is still recoverable. The stray entry is preserved for inspection
 // (quarantined aside), not deleted.
 await writeFile(join(gate,'stray.txt'),'stray');
 await acquireDaemonLock(lock);
 assert.equal(JSON.parse(await readFile(lock,'utf8')).pid,process.pid);
 // The gate directory is gone, but the stray entry survives in a
 // quarantine directory next to it, with its bytes intact.
 const names=await readdir(d);
 assert.equal(names.filter(n=>n==='daemon.lock').length,1);
 const qdirs=names.filter(n=>n.startsWith('daemon.lock.acquire.d.quarantine-'));
 assert.equal(qdirs.length,1);
 assert.deepEqual(await readdir(join(d,qdirs[0])),['stray.txt']);
 assert.equal(await readFile(join(d,qdirs[0],'stray.txt'),'utf8'),'stray');
}));

test('a gate with no valid owner marker recovers',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 const gate=lock+'.acquire.d';
 await mkdir(gate);
 await writeFile(join(gate,'stray.txt'),'stray');
 await acquireDaemonLock(lock);
 assert.equal(JSON.parse(await readFile(lock,'utf8')).pid,process.pid);
 // The stray entry is preserved for inspection (quarantined aside),
 // not deleted.
 const names=await readdir(d);
 assert.equal(names.filter(n=>n==='daemon.lock').length,1);
 const qdirs=names.filter(n=>n.startsWith('daemon.lock.acquire.d.quarantine-'));
 assert.equal(qdirs.length,1);
 assert.equal(await readFile(join(d,qdirs[0],'stray.txt'),'utf8'),'stray');
}));

// --- Remaining concerns (PR #32): unknown gate entries must be preserved
// for inspection (not deleted), and a lock replaced during stale recovery
// must be cleanly rejected. These tests reproduce both defects. ---
test('an unknown directory in an abandoned gate is quarantined, not deleted',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 const gate=lock+'.acquire.d';
 await mkdir(gate);
 await writeFile(join(gate,'owner-'+await deadPid()+'-00000000-0000-4000-8000-000000000000'),'');
 // An unknown directory (not just a file) must be preserved with its
 // contents, not recursively deleted.
 await mkdir(join(gate,'stray-dir'));
 await writeFile(join(gate,'stray-dir','inner.txt'),'inner');
 await acquireDaemonLock(lock);
 assert.equal(JSON.parse(await readFile(lock,'utf8')).pid,process.pid);
 const names=await readdir(d);
 const qdirs=names.filter(n=>n.startsWith('daemon.lock.acquire.d.quarantine-'));
 assert.equal(qdirs.length,1);
 assert.equal(await readFile(join(d,qdirs[0],'stray-dir','inner.txt'),'utf8'),'inner');
}));

test('a lock file replaced during stale recovery is preserved and startup is rejected',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 // A stale lock from a dead owner.
 await writeFile(lock,JSON.stringify({pid:await deadPid(),startedAt:new Date().toISOString()}));
 // Simulate a concurrent old-version daemon: between the new daemon's
 // read of the stale lock and its removal, the old daemon reclaims the
 // lock and starts. The new daemon must detect the replacement, reject
 // cleanly, and preserve the live lock — not delete it.
 const livePid=process.pid;
 let caught=null;
 try{
  await acquireDaemonLock(lock,{retries:2,delayMs:1,onBeforeStaleRemove:async()=>{
   await writeFile(lock,JSON.stringify({pid:livePid,startedAt:new Date().toISOString()}));
  }});
 }catch(error){caught=error;}
 assert.ok(caught,'acquireDaemonLock must reject when the lock is replaced during recovery');
 assert.match(caught.message,/mixed-version|concurrent|not supported/i,'error must name the unsupported combination: '+caught.message);
 // The live lock file is preserved, not deleted or replaced.
 assert.equal(JSON.parse(await readFile(lock,'utf8')).pid,livePid);
}));

test('a live gate owner still blocks even with a stray entry',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 const gate=lock+'.acquire.d';
 await mkdir(gate);
 const live='owner-'+process.pid+'-00000000-0000-4000-8000-000000000000';
 await writeFile(join(gate,live),JSON.stringify({pid:process.pid}));
 await writeFile(join(gate,'stray.txt'),'stray');
 await assert.rejects(acquireDaemonLock(lock,{retries:2,delayMs:1}),/recovery in progress/);
 // Neither the live owner's marker nor the stray entry may be removed
 // by a contender while the owner is alive.
 assert.deepEqual((await readdir(gate)).sort(),[live,'stray.txt'].sort());
}));

test('a hard-link failure reports unsupported hard links without absolute paths',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 // Simulate the raw error Node raises when link() is not supported:
 // it carries the absolute source and destination paths.
 const rawMessage="EPERM: operation not permitted, link '"+join(d,'src')+"' -> '"+lock+"'";
 let caught=null;
 try{
  await acquireDaemonLock(lock,{publishLink:async()=>{
   throw Object.assign(new Error(rawMessage),{code:'EPERM'});
  }});
 }catch(error){caught=error;}
 assert.ok(caught,'acquireDaemonLock must reject when the hard link fails');
 assert.equal(caught.code,'EPERM');
 assert.ok(!String(caught.message).includes(d),'error exposed absolute path: '+caught.message);
 assert.match(caught.message,/hard link/i,'error must name hard links: '+caught.message);
}));

test('an old-version daemon lock with a live owner blocks startup',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 // The lock format written by earlier daemon versions (98e9365 and
 // before): a JSON record with the owner's pid. A live owner from an
 // old version must block a new-version startup, so two workers can
 // never run against the same state directory.
 await writeFile(lock,JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));
 await assert.rejects(acquireDaemonLock(lock,{retries:2,delayMs:1}),/already locked/);
 assert.equal(JSON.parse(await readFile(lock,'utf8')).pid,process.pid);
}));

test('a legacy recovery file with a live owner blocks startup',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 // The recovery file left by the 0dc80fd-era daemon (a JSON record with
 // the holder's pid). A live holder must block a new-version startup.
 await writeFile(lock+'.acquire',JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()}));
 await assert.rejects(acquireDaemonLock(lock,{retries:2,delayMs:1}),/already locked/);
 assert.equal(JSON.parse(await readFile(lock+'.acquire','utf8')).pid,process.pid);
}));

const daemonPath=fileURLToPath(new URL('../scripts/omh-daemon.mjs',import.meta.url));
const deadPid=async()=>{
 const probe=spawn(process.execPath,['-e','']);
 await new Promise(resolve=>probe.once('close',resolve));
 return probe.pid;
};
async function crashWhileHoldingGate(lock){
 const moduleURL=new URL('./daemon-lock.mjs',import.meta.url).href;
 const child=spawn(process.execPath,['--input-type=module','-e',`
  import {acquireDaemonLock} from ${JSON.stringify(moduleURL)};
  await acquireDaemonLock(process.argv[1],{onBeforePublish:()=>{
   process.send('gate acquired');
   return new Promise(()=>{setInterval(()=>{},1000);});
  }});
 `,lock],{stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
 const closed=once(child,'close');
 const deadline=new AbortController();
 try{
  const [message]=await Promise.race([
   once(child,'message'),
   closed.then(()=>{throw Error('Gate owner exited before the crash checkpoint');}),
   delay(10000,undefined,{signal:deadline.signal}).then(()=>{throw Error('Gate checkpoint timed out');}),
  ]);
  assert.equal(message,'gate acquired');
  const gate=lock+'.acquire.d';
  const [marker]=await readdir(gate);
  assert.equal(JSON.parse(await readFile(join(gate,marker),'utf8')).pid,child.pid);
  assert.equal(child.kill('SIGKILL'),true);
  const [code]=await closed;
  assert.notEqual(code,0,'worker must exit without normal cleanup');
  assert.deepEqual(await readdir(gate),[marker]);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
 }finally{
  deadline.abort();
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  await closed;
 }
}

const recoveryScenarios=[
 ['stale daemon lock',async lock=>writeFile(lock,JSON.stringify({pid:await deadPid()}))],
 ['crash while holding the recovery gate',crashWhileHoldingGate],
];
for(const [scenario,prepare] of recoveryScenarios){
test('exactly one daemon starts after '+scenario,{timeout:40000},()=>dir(async d=>{
 const state=join(d,'state');
 await mkdir(state,{recursive:true});
 const workspaceFile=join(d,'workspace.txt');
 const credentialFile=join(state,'credentials.json');
 const workspaceBytes=Buffer.from('workspace fixture\n');
 const credentialBytes=Buffer.from('{"key":"placeholder-only"}\n');
 await writeFile(workspaceFile,workspaceBytes);
 await writeFile(credentialFile,credentialBytes);
 await prepare(join(state,'daemon.lock'));
 const useIpc=process.platform==='win32';
 const starters=Array.from({length:8},()=>spawn(process.execPath,[daemonPath],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:useIpc?['ignore','ignore','pipe','ipc']:['ignore','ignore','pipe'],
  detached:true,windowsHide:true
 }));
 const exitsByChild=new Map(starters.map(child=>[child,once(child,'close')]));
 const killAll=async()=>{
  for(const child of starters){
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  }
  await Promise.all(exitsByChild.values());
 };
 try{
  // Wait until all but one starter have exited (the winner stays alive).
  // Losers exit quickly on the lock; the bound is generous (20s) because
  // eight Node startups in parallel can be slow on a loaded machine —
  // a double-win still hangs the test instead of the runner, it just
  // takes the full bound to fail.
  for(let i=0;i<200;i++){
   if(starters.filter(c=>c.exitCode!==null).length>=7)break;
   await delay(100);
  }
  const exits=starters.map(c=>c.exitCode);
  const alive=starters.filter(c=>c.exitCode===null);
  const lockPid=await readFile(join(state,'daemon.lock'),'utf8').then(t=>JSON.parse(t).pid).catch(()=>null);
  assert.equal(alive.length,1,'exactly one daemon must win the lock, got '+alive.length+' alive (pids '+alive.map(c=>c.pid).join(',')+', lock pid '+lockPid+') and exits '+JSON.stringify(exits));
  // The winner's lock pid is the winner, and it is online.
  const lock=JSON.parse(await readFile(join(state,'daemon.lock'),'utf8'));
  assert.equal(lock.pid,alive[0].pid);
  let online=false;
  for(let i=0;i<80;i++){online=(await readHeartbeat(join(state,'daemon-health.json'))).online;if(online)break;await delay(100);}
  assert.equal(online,true);
  // Clean up the winner.
  const winner=alive[0];
  if(useIpc)winner.send({type:'omh-shutdown'});else winner.kill('SIGINT');
  const deadline=new AbortController();
  const [code]=await Promise.race([
   exitsByChild.get(winner),
   delay(5000,undefined,{signal:deadline.signal}).then(()=>{throw Error('winner shutdown timed out');}),
  ]).finally(()=>deadline.abort());
  assert.equal(code,0);
  assert.deepEqual(await readFile(workspaceFile),workspaceBytes);
  assert.deepEqual(await readFile(credentialFile),credentialBytes);
  assert.ok(!(await readdir(state)).some(name=>name.startsWith('daemon.lock.acquire.d')));
  await assert.rejects(readFile(join(state,'daemon.lock')),{code:'ENOENT'});
 }finally{
  await killAll();
 }
}));
}

const taskCrashScenarios=[
 {title:'replacement daemon recovers a read interrupted after its claim',operation:'read',status:'completed'},
 {title:'replacement daemon preserves an existing write after a crash before acknowledgment',operation:'write',status:'failed'},
];
for(const {title,operation,status} of taskCrashScenarios){
test(title,{timeout:25000},()=>dir(async d=>{
 const state=join(d,'state');
 const queueFile=join(state,'tasks.json');
 const workspaceFile=join(d,'workspace.txt');
 const content='workspace fixture\n';
 const writing=operation==='write';
 if(!writing)await writeFile(workspaceFile,content);
 const kind='workspace.'+operation;
 const queue=new TaskQueue(queueFile,{[kind]:()=>{}});
 const task=await queue.enqueue(kind,{path:'workspace.txt',...(writing?{content,approved:true}:{approved:false})});
 const observations=join(d,'io-attempts.txt');
 // Pause a read before I/O, or a write after the exclusive create succeeds.
 // The checkpoint runs only for this fixture in the test subprocesses.
 const preload='data:text/javascript,'+encodeURIComponent(`
  import fs from 'node:fs';
  import {basename} from 'node:path';
  import {syncBuiltinESMExports} from 'node:module';
  const {appendFile}=fs.promises;
  const operation=process.env.OMH_TEST_OPERATION;
  const method=operation==='write'?'writeFile':'readFile';
  const original=fs.promises[method];
  fs.promises[method]=async function(file,...args){
   if(typeof file!=='string'||basename(file)!=='workspace.txt')return original(file,...args);
   await appendFile(process.env.OMH_TEST_OBSERVATIONS,process.pid+'\\n');
   if(process.env.OMH_TEST_PAUSE_IO==='1'){
    if(operation==='write')await original(file,...args);
    process.send('I/O checkpoint');
    await new Promise(()=>{setInterval(()=>{},1000);});
   }
   return original(file,...args);
  };
  syncBuiltinESMExports();
 `);
 const children=[];
 const start=pause=>{
  const child=spawn(process.execPath,['--import',preload,daemonPath],{
   cwd:d,windowsHide:true,stdio:['ignore','ignore','inherit','ipc'],
   env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'1000',
    OMH_TRACE:'1',OMH_TEST_PAUSE_IO:pause?'1':'0',OMH_TEST_OBSERVATIONS:observations,OMH_TEST_OPERATION:operation},
  });
  const closed=once(child,'close');
  children.push({child,closed});
  return {child,closed};
 };
 const rawTasks=async()=>JSON.parse(await readFile(queueFile,'utf8'));
 const deadline=new AbortController();
 try{
  const first=start(true);
  const [message]=await Promise.race([
   once(first.child,'message'),
   first.closed.then(()=>{throw Error('Original daemon exited before the I/O checkpoint');}),
   delay(8000,undefined,{signal:deadline.signal}).then(()=>{throw Error('I/O checkpoint timed out');}),
  ]);
  deadline.abort();
  assert.equal(message,'I/O checkpoint');
  assert.equal(await readFile(workspaceFile,'utf8'),content);
  const before=await stat(workspaceFile);
  const snapshot=await rawTasks();
  assert.equal(snapshot.tasks[0].status,'running');
  assert.equal(snapshot.tasks[0].workerPid,first.child.pid);
  assert.equal(snapshot.tasks[0].attempts,1);
  assert.equal(first.child.kill('SIGKILL'),true);
  assert.notEqual((await first.closed)[0],0);

  // Age the crashed worker's lease in the fixture so the test can exercise
  // normal expiry without waiting 15 minutes or changing the daemon clock.
  snapshot.tasks[0].lastSeenAt=new Date(Date.now()-16*60_000).toISOString();
  await writeFile(queueFile,JSON.stringify(snapshot));
  const replacement=start(false);
  const trace=new TraceJournal(join(state,'audit.jsonl'));
  // The write case never runs the task a second time (the approval was
  // spent when the first daemon claimed it), so no task.finished entry
  // is recorded: wait for the interrupted outcome in the queue file.
  // The read case is re-run by the replacement, so it records task.finished.
  let completed;
  if(writing){
   for(let i=0;i<160;i++){
    const t=(await rawTasks()).tasks.find(x=>x.id===task.id);
    if(t&&t.status===status){completed={fields:{status:t.status}};break;}
    if(replacement.child.exitCode!==null)break;
    await delay(50);
   }
  }else{
   for(let i=0;i<160;i++){
    completed=(await trace.read()).find(entry=>entry.type==='task.finished'&&entry.fields.id===task.id);
    if(completed||replacement.child.exitCode!==null)break;
    await delay(50);
   }
  }
  assert.equal(completed?.fields.status,status);
  replacement.child.send({type:'omh-shutdown'});
  const shutdownDeadline=new AbortController();
  const [code]=await Promise.race([
   replacement.closed,
   delay(5000,undefined,{signal:shutdownDeadline.signal}).then(()=>{throw Error('Replacement shutdown timed out');}),
  ]).finally(()=>shutdownDeadline.abort());
  assert.equal(code,0);
  const {tasks}=await rawTasks();
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].id,task.id);
  assert.equal(tasks[0].status,status);
  if(writing){
   // The approval was spent when the first daemon claimed the task, and
   // its outcome is unknown (the worker crashed before recording it).
   // Recovery records the interrupted outcome and never re-invokes the
   // write handler, so the original file survives and no approval is replayed.
   assert.match(tasks[0].error,/outcome unknown/i);
   assert.equal(tasks[0].result,undefined);
   assert.equal(await readFile(workspaceFile,'utf8'),content);
   const after=await stat(workspaceFile);
   assert.equal(after.mtimeMs,before.mtimeMs);
   assert.equal(after.ino,before.ino);
   assert.equal(tasks[0].attempts,1);
   assert.equal(await readFile(observations,'utf8'),first.child.pid+'\n');
   assert.equal((await trace.read()).filter(entry=>entry.type==='task.finished'&&entry.fields.id===task.id).length,0);
  }else{
   assert.equal(tasks[0].result,content);
   assert.equal(tasks[0].attempts,2);
   assert.equal(await readFile(observations,'utf8'),first.child.pid+'\n'+replacement.child.pid+'\n');
   assert.equal((await trace.read()).filter(entry=>entry.type==='task.finished'&&entry.fields.id===task.id).length,1);
  }
  await assert.rejects(readFile(join(state,'daemon.lock')),{code:'ENOENT'});
 }finally{
  deadline.abort();
  for(const {child} of children){
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  }
  await Promise.all(children.map(({closed})=>closed));
 }
}));
}
