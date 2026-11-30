import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,mkdir,readdir,stat,rename} from 'node:fs/promises';
import {spawn} from 'node:child_process';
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
import {reclaimStaleLock,acquireDaemonLock} from './daemon-lock.mjs';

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

// --- Blocker 1: simultaneous startups must not both acquire the daemon lock ---
// EVIDENCE NOTE (2026-11-30, per Taylor's review): the deterministic
// interleaving test below is the meaningful proof for this race. It
// forces the exact interleaving — a live lock appearing after the
// reclaim has already decided its owner is dead — and the old
// unconditional `rm` would delete that live lock, so the test FAILS
// against the original implementation and PASSES against the fix.
// The concurrent-spawn test after it is timing-based only: it passed
// 6/6 against the original implementation, because the read-check-rm
// race window is only microseconds wide and does not reproduce
// reliably by timing alone. Keep both tests — the deterministic one
// proves the bug, the concurrent one proves the fixed code survives
// real simultaneous startups — but do not treat a concurrent-test
// pass as proof the race is gone on its own.
test('blocker 1: a live lock appearing mid-reclaim survives the reclaim',()=>dir(async d=>{
 const lock=join(d,'daemon.lock');
 const dead=await (async()=>{const p=spawn(process.execPath,['-e','']);await new Promise(r=>p.once('close',r));return p.pid;})();
 await writeFile(lock,JSON.stringify({pid:dead,startedAt:new Date().toISOString()}));
 const live=JSON.stringify({pid:process.pid,startedAt:new Date().toISOString()});
 // Interleave: after the reclaim has decided the owner is dead, a live
 // owner acquires the lock path. The reclaim must not remove it.
 const reclaimed=await reclaimStaleLock(lock,{onChecked:async()=>{await writeFile(lock,live);}});
 assert.equal(reclaimed,true,'dead owner was reclaimed');
 assert.equal(await readFile(lock,'utf8'),live,'live lock was deleted by the reclaim');
 assert.equal((await readdir(d)).filter(n=>n.includes('.claim-')).length,0);
 // A live lock is never reclaimed, and an unparseable lock is never reclaimed.
 assert.equal(await reclaimStaleLock(lock),false);
 assert.equal(await readFile(lock,'utf8'),live);
 await writeFile(lock,'{broken');
 assert.equal(await reclaimStaleLock(lock),false);
 assert.equal(await readFile(lock,'utf8'),'{broken');
 // A dead lock is reclaimed and the path is freed.
 await writeFile(lock,JSON.stringify({pid:dead,startedAt:new Date().toISOString()}));
 assert.equal(await reclaimStaleLock(lock),true);
 await assert.rejects(readFile(lock),{code:'ENOENT'});
}));
const daemonPath=fileURLToPath(new URL('../scripts/omh-daemon.mjs',import.meta.url));
const deadPid=async()=>{
 const probe=spawn(process.execPath,['-e','']);
 await new Promise(resolve=>probe.once('close',resolve));
 return probe.pid;
};
// Timing-based only: this test passed 6/6 against the original
// implementation (see the evidence note above the deterministic test).
// It is kept as a real-startup sanity check, not as the race proof.
test('blocker 1: only one of many simultaneous startups with a stale lock wins',()=>dir(async d=>{
 const state=join(d,'state');
 await mkdir(state,{recursive:true});
 const pid=await deadPid();
 await writeFile(join(state,'daemon.lock'),JSON.stringify({pid,startedAt:new Date(Date.now()-3600000).toISOString()}));
 const useIpc=process.platform==='win32';
 const starters=Array.from({length:8},()=>spawn(process.execPath,[daemonPath],{
  cwd:d,env:{...process.env,OMH_WORKSPACE:d,OMH_STATE_DIR:state,OMH_TICK_MS:'60000'},
  stdio:useIpc?['ignore','ignore','pipe','ipc']:['ignore','ignore','pipe'],
  detached:true,windowsHide:true
 }));
 const killAll=async()=>{for(const c of starters){if(c.exitCode===null){try{c.kill('SIGKILL');}catch{}} }await Promise.all(starters.map(c=>c.exitCode!==null?Promise.resolve():new Promise(r=>c.once('close',r))));};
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
  await Promise.race([new Promise(r=>winner.once('close',r)),delay(5000).then(()=>{throw Error('winner shutdown timed out');})]);
  await assert.rejects(readFile(join(state,'daemon.lock')),{code:'ENOENT'});
 }finally{
  await killAll();
 }
}));
