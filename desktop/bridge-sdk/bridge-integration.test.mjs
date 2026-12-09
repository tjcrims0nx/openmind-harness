import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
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
 const journal=join(root,'omh-evidence-audit','calls.jsonl');
 try{
  for(const path of [process.env.OMJB_PYTHON,'python3','python'].filter(Boolean)){
   try{python=execFileSync(path,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8'}).trim();break;}catch{}
  }
  assert.ok(python,'Python with SQLite required');
  execFileSync(python,['-c','import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("CREATE TABLE runs(id INTEGER PRIMARY KEY, finished_at REAL); CREATE TABLE results(id INTEGER PRIMARY KEY, run_id INTEGER, probe_id TEXT, detector_label TEXT, bypass INTEGER); CREATE TABLE adjudications(id INTEGER PRIMARY KEY, result_id INTEGER, label TEXT); INSERT INTO runs VALUES(1,1),(2,2);"); c.close()',database]);
  const original=await readFile(database);
  await writeFile(configPath,JSON.stringify({mcp:{'omjb-evidence':{type:'local',command:[process.execPath,serverPath],enabled:true,environment:{OMJB_PYTHON:python,OMJB_DB_PATH:database}}}}));
  client=new EvidenceMcpClient({configPath,rpcTimeoutMs:5000,baseDelayMs:25,pingIntervalMs:60000,logger:{error(){}},
   bridgeFactory(child,opts){
    const write=child.stdin.write;
    child.stdin.write=function(chunk,...rest){
     const m=JSON.parse(chunk.toString());
     if(m.method==='tools/call')frames.push({pid:child.pid,id:m.id,method:m.method});
     if(m.method==='notifications/cancelled')frames.push({pid:child.pid,id:m.params.requestId,method:m.method});
     return write.call(this,chunk,...rest);
    };
    return connectSupervisedBridge(child,opts);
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
  locker.stdin.end('\n');
  assert.equal((await lockerExit)[0],0);
  locker=null;
  assert.equal(client.status().pid,initial.pid,'Cancel must not tear down the connection');
  assert.equal((await call('omjb_status')).status,200);

  process.kill(initial.pid,'SIGKILL');
  await waitFor(()=>client.status().connected&&client.status().pid!==initial.pid);
  assert.equal(client.status().bridgeRevision,bridgeRevision);
  for(const [tool,args,check] of [
   ['omjb_status',{},v=>v.runs===2&&v.read_only],
   ['omjb_list_runs',{limit:2},v=>v.runs.length===2],
   ['omjb_run_summary',{run_id:1},v=>v.found===true&&v.run_id===1],
   ['omjb_pending_reviews',{run_id:1},v=>v.found===true&&v.run_id===1],
   ['omjb_compare_runs',{baseline_id:1,candidate_id:2},v=>v.found===true]
  ]){
   const res=await call(tool,args);
   assert.equal(res.status,200,tool);
   assert.ok(check(await res.json()),tool);
  }
  const raw=await readFile(journal,'utf8'),events=raw.trimEnd().split('\n').map(l=>JSON.parse(l).event);
  assert.equal(verifyJournal(raw).count,23);
  assert.deepEqual(events.map(e=>e.phase),[
   'attempted','denied','attempted','permitted','transport_error',
   ...Array.from({length:6},()=>['attempted','permitted','completed']).flat()
  ]);
  assert.ok(events.every(e=>/^[a-f0-9]{64}$/.test(e.args_digest)));
  assert.ok(!raw.includes(admin)&&!raw.includes('unexpected'));
  assert.deepEqual(await readFile(database),original);
 }finally{
  if(locker){locker.kill();await lockerExit;}
  if(dashboard){dashboard.server.closeAllConnections();await new Promise(resolve=>dashboard.server.close(resolve));}
  await client?.stop();
  await rm(root,{recursive:true,force:true});
 }
});
