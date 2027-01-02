import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {EvidenceMcpClient,EVIDENCE_TOOLS} from '../../modules/omjb-lifecycle.mjs';
import {verifyJournal} from '../../modules/bridge-audit/audit-journal.mjs';
import {startDashboardServer} from '../../scripts/omh-dashboard.mjs';
import {connectSupervisedBridge,bridgeRevision} from './dist/bridge.mjs';

async function waitFor(fn){
 const end=Date.now()+10000;
 while(Date.now()<end){if(await fn())return;await sleep(20);}
 throw new Error('Bridge integration condition timed out');
}
test('pinned SDK on the real dashboard: authorize, cancel in flight, reconnect and verify journal',{timeout:40000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'omh-sdk-'));
 const database=join(root,'evidence.db'),configPath=join(root,'evidence.json');
 const serverPath=fileURLToPath(new URL('../../plugins/omjb-mcp/server.mjs',import.meta.url));
 let python,locker,lockerExit,dashboard,client;
 const frames=[];
 let firstPid, rejectOldPing;
 const journal=join(root,'omh-evidence-audit','calls.jsonl');
 try{
  for(const path of [process.env.OMJB_PYTHON,'python3','python'].filter(Boolean)){
   try{python=execFileSync(path,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8'}).trim();break;}catch{}
  }
  assert.ok(python,'Python with SQLite required');
  execFileSync(python,['-c','import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("CREATE TABLE runs(id INTEGER PRIMARY KEY, finished_at REAL); CREATE TABLE results(id INTEGER PRIMARY KEY, run_id INTEGER, probe_id TEXT, detector_label TEXT, bypass INTEGER, provenance TEXT, response_sha256 TEXT); CREATE TABLE adjudications(id INTEGER PRIMARY KEY, result_id INTEGER, label TEXT); INSERT INTO runs VALUES(1,1),(2,2); INSERT INTO results VALUES(1,1,\'PRIVATE_PROBE\',\'review\',1,\'PRIVATE_PROVENANCE\',\'PRIVATE_HASH\'),(2,2,\'PRIVATE_PROBE\',\'refusal\',0,NULL,NULL); INSERT INTO adjudications VALUES(1,1,\'unclear\'); CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY); CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,expected_label TEXT,decision TEXT); INSERT INTO guard_eval_runs VALUES(1); INSERT INTO guard_eval_results VALUES(1,1,\'benign\',\'allow\');"); c.close()',database]);
  const original=await readFile(database);
  await writeFile(configPath,JSON.stringify({mcp:{'omjb-evidence':{type:'local',command:[process.execPath,serverPath],enabled:true,environment:{OMJB_PYTHON:python,OMJB_DB_PATH:database}}}}));
  client=new EvidenceMcpClient({configPath,rpcTimeoutMs:5000,baseDelayMs:25,pingIntervalMs:100,logger:{error(){}},
   async bridgeFactory(child,opts){
    const write=child.stdin.write;
    child.stdin.write=function(chunk,...rest){
     const m=JSON.parse(chunk.toString());
     if(m.method==='tools/call')frames.push({pid:child.pid,id:m.id,method:m.method});
     if(m.method==='notifications/cancelled')frames.push({pid:child.pid,id:m.params.requestId,method:m.method});
     return write.call(this,chunk,...rest);
    };
    const bridge=await connectSupervisedBridge(child,opts);
    if(firstPid!==undefined)return bridge;
    firstPid=child.pid;
    // Only delay completion of the first child's heartbeat. The real SDK,
    // stdio handshake and all evidence tool calls still run unchanged.
    return {...bridge,ping:()=>new Promise((_,reject)=>{rejectOldPing=reject;})};
   }
  });
  const admin='fixture-'+('a'.repeat(40));
  dashboard=await startDashboardServer(join(root,'state'),{port:0,workspace:root,adminToken:admin,evidenceMcp:client});
  const origin='http://127.0.0.1:'+dashboard.server.address().port;
  const session=await fetch(origin+'/api/session').then(r=>r.json());
  const headers={Origin:origin,'Content-Type':'application/json','X-OMH-CSRF':session.csrf,'X-OMH-Admin-Token':admin};
  const call=(tool, args={}, options={})=>fetch(origin+'/api/plugins/omjb/call',{
   method:'POST',headers:options.headers??headers,signal:options.signal,body:JSON.stringify({tool,arguments:args})
  });
  const initial=client.status();
  assert.ok(initial.connected,initial.lastError??'Not connected');
  assert.equal(initial.bridgeRevision,bridgeRevision);
  assert.deepEqual([...initial.tools].sort(),[...EVIDENCE_TOOLS].sort());
  assert.equal((await call('omjb_status',{}, {headers:{...headers,'X-OMH-Admin-Token':'denied'}})).status,403);
  assert.equal((await call('omjb_status',{unexpected:1})).status,400);
  assert.equal(frames.length,0,'Denied calls must not dispatch');
  locker=spawn(python,['-u','-c','import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("BEGIN EXCLUSIVE"); print("locked",flush=True); sys.stdin.readline(); c.rollback(); c.close()',database],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  lockerExit=once(locker,'close');
  assert.equal((await once(locker.stdout,'data'))[0].toString().trim(),'locked');

  const abort=new AbortController();
  const inflight=assert.rejects(call('omjb_status',{}, {signal:abort.signal}),{name:'AbortError'});
  await waitFor(()=>frames.some(f=>f.method==='tools/call'));
  const sent=frames.find(f=>f.method==='tools/call');
  abort.abort();
  await inflight;
  await waitFor(()=>frames.some(f=>f.method==='notifications/cancelled'));
  assert.deepEqual(frames.find(f=>f.method==='notifications/cancelled'),{...sent,method:'notifications/cancelled'});
  await waitFor(async()=>{
   const raw=await readFile(journal,'utf8');
   return raw.endsWith('\n')&&verifyJournal(raw).count===5;
  });
  // A visible journal entry precedes fsync and exclusive writer release.
  // Wait for durable completion before issuing the single follow-up call.
  await waitFor(async()=>{
   try{await stat(journal+'.writer.lock');return false;}
   catch(error){if(error.code==='ENOENT')return true;throw error;}
  });
  locker.stdin.end('\n');
  assert.equal((await lockerExit)[0],0);
  locker=null;
  assert.equal(client.status().pid,initial.pid,'Cancel must not tear down the connection');
  assert.equal((await call('omjb_status')).status,200);

  await waitFor(()=>typeof rejectOldPing==='function');
  process.kill(initial.pid,'SIGKILL');
  await waitFor(()=>client.status().connected&&client.status().pid!==initial.pid);
  assert.equal(client.status().bridgeRevision,bridgeRevision);
  const replacement=client.status().pid;
  rejectOldPing(new Error('Late heartbeat from previous child'));
  await waitFor(()=>client.status().lastPingAt!==null);
  assert.equal(client.status().pid,replacement,'Old heartbeat cannot kill or replace the new connection');
  assert.equal(client.status().restarts,1);
  for(const [tool,args,check] of [
   ['omjb_status',{},v=>v.runs===2&&v.read_only&&v.guard_evaluation?.observations===1&&v.guard_evaluation?.pending_review===null&&v.guard_evaluation?.decisions?.allow===1],
   ['omjb_list_runs',{limit:2},v=>v.runs.length===2],
   ['omjb_run_summary',{run_id:1},v=>v.found===true&&v.run_id===1&&v.reviewed===1&&v.pending_review===0&&v.provenance?.with_provenance===1&&v.provenance?.with_response_sha256===1],
   ['omjb_pending_reviews',{run_id:1},v=>v.found===true&&v.run_id===1],
   ['omjb_compare_runs',{baseline_id:1,candidate_id:2},v=>v.found===true&&v.changed_detector_labels===1&&v.matched_unique_probe_ids===1&&v.ambiguous_probe_groups===0]
  ]){
   const res=await call(tool,args);
   assert.equal(res.status,200,tool);
   const report=await res.json();
   assert.ok(check(report),tool);
   assert.equal(JSON.stringify(report).includes('PRIVATE_'),false);
  }
  const raw=await readFile(journal,'utf8'),events=raw.trimEnd().split('\n').map(l=>JSON.parse(l).event);
  assert.equal(verifyJournal(raw).count,23);
  assert.deepEqual(events.map(e=>e.phase),[
   'attempted','denied','attempted','permitted','cancelled',
   ...Array.from({length:6},()=>['attempted','permitted','completed']).flat()
  ]);
  assert.ok(events.every(e=>/^[a-f0-9]{64}$/.test(e.args_digest)));
  assert.ok(!raw.includes(admin)&&!raw.includes('unexpected'));
  assert.deepEqual(await readFile(database),original);
 }finally{
  rejectOldPing?.(new Error('Test cleanup'));
  if(locker){locker.kill();await lockerExit;}
  if(dashboard){dashboard.server.closeAllConnections();await new Promise(resolve=>dashboard.server.close(resolve));}
  await client?.stop();
  await rm(root,{recursive:true,force:true});
 }
});

test('real desktop evidence requires the operator-retained signed receipt when opted in',{timeout:30000},async()=>{
 const {generateKeyPairSync}=await import('node:crypto');
 const {chmod,rename}=await import('node:fs/promises');
 const {openAuditJournal,createAuditCheckpoint}=await import('../../modules/bridge-audit/audit-journal.mjs');
 const {desktopAuditCheckpointStore}=await import('../../modules/omjb-authorized.mjs');
 const root=await mkdtemp(join(tmpdir(),'omh-signed-evidence-'));
 const profile=join(root,'profile'),store=join(root,'independent-receipts');
 const {mkdir}=await import('node:fs/promises');
 const auditDir=join(profile,'omh-evidence-audit'),audit=join(auditDir,'calls.jsonl');
 const database=join(root,'evidence.db'),configPath=join(profile,'evidence.json');
 const receiptPath=join(store,'receipt.json'),journalId='local-tests';
 let client,dashboard;
 try{
  await mkdir(auditDir,{mode:0o700,recursive:true});
  await chmod(auditDir,0o700);
  await mkdir(store,{mode:0o700});
  const journal=await openAuditJournal(audit);
  try{
   await journal.append({id:'00000000-0000-4000-8000-000000000001',tool:'omjb_status',phase:'attempted',at:new Date().toISOString(),args_digest:journal.digestArgs({})});
  }finally{await journal.close();}
  const seed=await readFile(audit,'utf8');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const valid=createAuditCheckpoint(seed,{journalId,privateKey});
  const env={OMH_EVIDENCE_AUDIT_CHECKPOINT_STORE:JSON.stringify({path:receiptPath,journalId,publicKey:publicKey.export({type:'spki',format:'pem'})})};
  assert.equal(desktopAuditCheckpointStore({}),undefined);
  assert.throws(()=>desktopAuditCheckpointStore({OMH_EVIDENCE_AUDIT_CHECKPOINT_STORE:''}),/Invalid desktop audit checkpoint/);
  await writeFile(receiptPath,JSON.stringify(valid),{mode:0o600});
  let python;
  for(const path of [process.env.OMJB_PYTHON,'python3','python'].filter(Boolean)){
   try{python=execFileSync(path,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8'}).trim();break;}catch{}
  }
  assert.ok(python,'Python with SQLite required');
  execFileSync(python,['-c','import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("CREATE TABLE runs(id INTEGER PRIMARY KEY,finished_at REAL); CREATE TABLE results(id INTEGER PRIMARY KEY,run_id INTEGER,probe_id TEXT,detector_label TEXT,bypass INTEGER); CREATE TABLE adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT); INSERT INTO runs VALUES(1,1);"); c.close()',database]);
  const serverPath=fileURLToPath(new URL('../../plugins/omjb-mcp/server.mjs',import.meta.url));
  await writeFile(configPath,JSON.stringify({mcp:{'omjb-evidence':{type:'local',command:[process.execPath,serverPath],enabled:true,environment:{OMJB_PYTHON:python,OMJB_DB_PATH:database}}}}));
  client=new EvidenceMcpClient({configPath,baseDelayMs:25,pingIntervalMs:100,rpcTimeoutMs:5000,logger:{error(){}},
   bridgeFactory:connectSupervisedBridge,auditCheckpointStore:desktopAuditCheckpointStore(env)});
  const admin='fixture-'+('b'.repeat(40));
  dashboard=await startDashboardServer(join(root,'state'),{port:0,workspace:root,adminToken:admin,evidenceMcp:client});
  assert.ok(client.status().connected);
  const origin='http://127.0.0.1:'+dashboard.server.address().port;
  const session=await fetch(origin+'/api/session').then(res=>res.json());
  const query=()=>fetch(origin+'/api/plugins/omjb/call',{
   method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-OMH-CSRF':session.csrf,'X-OMH-Admin-Token':admin},
   body:JSON.stringify({tool:'omjb_status',arguments:{}})
  });
  const first=await query();assert.equal(first.status,200);assert.equal((await first.json()).read_only,true);
  const accepted=await readFile(audit,'utf8');
  assert.equal(verifyJournal(accepted).count,4);
  await rename(receiptPath,receiptPath+'.saved');
  const noReceipt=await query();assert.equal(noReceipt.status,503);
  assert.equal(await noReceipt.text(),'Evidence query unavailable');
  const other=generateKeyPairSync('ed25519');
  await writeFile(receiptPath,JSON.stringify(createAuditCheckpoint(seed,{journalId,privateKey:other.privateKey})));
  const wrongSigner=await query();assert.equal(wrongSigner.status,503);
  assert.equal(await wrongSigner.text(),'Evidence query unavailable');
  assert.equal(await readFile(audit,'utf8'),accepted);
  await rm(receiptPath);
  await rename(receiptPath+'.saved',receiptPath);
  const restored=await query();assert.equal(restored.status,200);await restored.text();
  assert.equal(verifyJournal(await readFile(audit,'utf8')).count,7);
 }finally{
  try{if(dashboard){dashboard.server.closeAllConnections();await new Promise(resolve=>dashboard.server.close(resolve));}await client?.stop();}
  finally{await rm(root,{recursive:true,force:true});}
 }
});
