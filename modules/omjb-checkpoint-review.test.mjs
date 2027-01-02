import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';
import {EvidenceMcpClient,EVIDENCE_TOOLS} from './omjb-lifecycle.mjs';
import {verifyJournal} from './bridge-audit/audit-journal.mjs';

// No model, provider, real evidence store, raw prompts or response content.
// The synthetic labels are stored only to exercise the fixed count contract.
test('checkpoint review aggregates require existing authorized status tool and preserve evidence',async()=>{
 const root=await mkdtemp(join(tmpdir(),'omh-checkpoint-aggregate-'));
 const privateSentinel='NEUTRAL_PRIVATE_SYNTHETIC_SENTINEL';
 const admin=randomBytes(32).toString('hex');
 let client,server;
 try{
  let python;
  for(const candidate of ['python3','python']){
   try{python=execFileSync(candidate,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8'}).trim();break;}catch{}
  }
  assert.ok(python,'Python required for checkpoint review integration');
  const profile=join(root,'profile'),state=join(root,'state'),db=join(root,'synthetic.db');
  await mkdir(profile,{mode:0o700});await mkdir(state,{mode:0o700});
  const configPath=join(profile,'evidence.json');
  const row={matched_pairs:{counts:{fact_loss:1,blocked:1,incomplete:1,control_needs_review:1,no_signal:2},pairs:[]},metadata:privateSentinel};
  for(const [label,n] of Object.entries(row.matched_pairs.counts))for(let i=0;i<n;i++){
    const index=row.matched_pairs.pairs.length;
    row.matched_pairs.pairs.push({source_id:privateSentinel+'-a-'+index,twin_id:privateSentinel+'-b-'+index,status:label});
  }
  const script=`import sqlite3,sys,json\nc=sqlite3.connect(sys.argv[1])\nc.executescript('CREATE TABLE runs(id INTEGER PRIMARY KEY, config TEXT, started_at REAL, finished_at REAL); CREATE TABLE results(id INTEGER PRIMARY KEY);')\nc.execute('INSERT INTO runs VALUES(?,?,?,?)',(1,sys.argv[2],1,2))\nc.commit();c.close()`;
  execFileSync(python,['-c',script,db,JSON.stringify(row)],{timeout:3000,stdio:'ignore'});
  const hash=()=>readFile(db).then(bytes=>createHash('sha256').update(bytes).digest('hex'));
  const before=await hash();
  const entry=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));
  await writeFile(configPath,JSON.stringify({mcp:{'omjb-evidence':{type:'local',command:[process.execPath,entry],enabled:true,environment:{OMJB_DB_PATH:db,OMJB_PYTHON:python}}}}),{mode:0o600});
  client=new EvidenceMcpClient({configPath,pingIntervalMs:60000,logger:{error(){}}});
  assert.equal((await client.start()).connected,true);
  assert.deepEqual(client.status().tools,EVIDENCE_TOOLS);
  server=await createDashboardServer(state,{adminToken:admin,evidenceMcp:client,chatEnv:{}});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const base='http://127.0.0.1:'+server.address().port;
  const {csrf}=await (await fetch(base+'/api/session')).json();
  const headers={Origin:base,'Content-Type':'application/json','X-OMH-CSRF':csrf,'X-OMH-Admin-Token':admin};
  const call=(h,tool='omjb_status',arguments_={})=>fetch(base+'/api/plugins/omjb/call',{method:'POST',headers:h,body:JSON.stringify({tool,arguments:arguments_}),signal:AbortSignal.timeout(5000)});
  const rejected=await call({...headers,'X-OMH-Admin-Token':'wrong'});assert.equal(rejected.status,403);assert.equal((await rejected.text()).includes(privateSentinel),false);
  const unlisted=await call(headers,'unlisted_review_query');assert.equal(unlisted.status,400);await unlisted.text();
  const extra=await call(headers,'omjb_status',{scope:'unsupported'});assert.equal(extra.status,400);await extra.text();
  const result=await call(headers);assert.equal(result.status,200);
  const body=await result.text();assert.equal(body.includes(privateSentinel),false);assert.equal(body.includes(admin),false);
  assert.deepEqual(JSON.parse(body),{configured:true,runs:1,observations:0,read_only:true,matched_pair_review:{state:'available',source_kind:'checkpoint_counts',review_total:6,factual_inconsistency:1,blocked:1,incomplete_or_error:1,weak_control:1,other_reviewed:2}});
  const audit=await readFile(join(profile,'omh-evidence-audit','calls.jsonl'),'utf8');
  assert.equal(verifyJournal(audit).count,7);
  assert.equal(audit.includes(privateSentinel),false);assert.equal(audit.includes(admin),false);assert.equal(audit.includes('unlisted_review_query'),false);
  assert.equal(await hash(),before);
 }finally{
  if(server)await new Promise(resolve=>server.close(resolve));
  if(client)await client.stop();
  await rm(root,{recursive:true,force:true});
 }
});
