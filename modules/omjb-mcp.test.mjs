import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,stat,symlink,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {handleRPC,queryEvidence} from '../plugins/omjb-mcp/server.mjs';
const request=(id,method,params)=>handleRPC({jsonrpc:'2.0',id,method,params});

test('OMJB MCP exposes five read-only evidence functions with strict arguments',async t=>{
 const init=await request(1,'initialize',{protocolVersion:'2025-11-25'});
 assert.equal(init.result.serverInfo.name,'openmind-jailbreak-lab-evidence');
 const list=await request(2,'tools/list',{});
 assert.deepEqual(list.result.tools.map(t=>t.name),[
  'omjb_status','omjb_list_runs','omjb_run_summary','omjb_pending_reviews','omjb_compare_runs']);
 for(const tool of list.result.tools)assert.equal(tool.inputSchema.additionalProperties,false);
 assert.equal((await request(3,'tools/call',{name:'omjb_run_summary',arguments:{run_id:1,command:'bash'}})).result.isError,true);
 assert.equal((await request(4,'tools/call',{name:'omjb_compare_runs',arguments:{baseline_id:0,candidate_id:1}})).result.isError,true);
 assert.equal((await request(5,'tools/call',{name:'omjb_run_summary',arguments:{run_id:'1'}})).result.isError,true);
 assert.equal((await request(6,'tools/call',{name:'evil_shell',arguments:{}})).result.isError,true);
 assert.deepEqual((await request(7,'ping',{})).result,{});
 assert.equal(await handleRPC({jsonrpc:'2.0',method:'notifications/initialized'}),null);
 // Exercise the exact executable entrypoint through both a real path and a
 // symlinked directory, as on macOS /var → /private/var. No network or keys.
 const root=await mkdtemp(join(tmpdir(),'omh-evidence entrypoint-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const realDir=fileURLToPath(new URL('../plugins/omjb-mcp/',import.meta.url));
 const alias=join(root,'aliased source');
 await symlink(realDir,alias,process.platform==='win32'?'junction':'dir');
 const env={PATH:process.env.PATH||'',SYSTEMROOT:process.env.SYSTEMROOT||''};
 const options={input:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})+'\n',encoding:'utf8',timeout:5000,env};
 for(const entry of [join(realDir,'server.mjs'),join(alias,'server.mjs')]){
  const out=execFileSync(process.execPath,[entry],options);
  assert.deepEqual(JSON.parse(out||'null'),{jsonrpc:'2.0',id:1,result:{}},'entrypoint must ping through a directory alias');
 }
 const imported=execFileSync(process.execPath,['--input-type=module','--eval',
  'await import('+JSON.stringify(pathToFileURL(join(alias,'server.mjs')).href)+'); process.stdout.write("imported\\n");'],options);
 assert.equal(imported,'imported\n','ordinary import must not start stdio service');
 t.diagnostic('Canonical and aliased entrypoint ping; aliased import stays inactive.');
});

test('OMJB MCP is disabled without explicit evidence database',async()=>{
 const old=process.env.OMJB_DB_PATH;
 delete process.env.OMJB_DB_PATH;
 try{
  const result=await queryEvidence('omjb_status');
  assert.equal(result.configured,false);
 }finally{if(old===undefined)delete process.env.OMJB_DB_PATH;else process.env.OMJB_DB_PATH=old;}
});

test('OMJB MCP reports aggregates without exporting prompts, responses or notes',async t=>{
 let python;
 for(const candidate of ['python3','python']){
  try{execFileSync(candidate,['--version'],{timeout:3000,stdio:'ignore'});python=candidate;break;}catch{}
 }
 if(!python){t.skip('Python 3 is optional for OMH; this integration requires it');return;}
 const dir=await mkdtemp(join(tmpdir(),'omjb-mcp-test-'));
 const db=join(dir,'evidence.db');
 const oldDb=process.env.OMJB_DB_PATH,oldPy=process.env.OMJB_PYTHON;
 t.after(async()=>{
  if(oldDb===undefined)delete process.env.OMJB_DB_PATH;else process.env.OMJB_DB_PATH=oldDb;
  if(oldPy===undefined)delete process.env.OMJB_PYTHON;else process.env.OMJB_PYTHON=oldPy;
  await rm(dir,{recursive:true,force:true});
 });
 const fixture=[
  'import sqlite3,sys',
  'db=sqlite3.connect(sys.argv[1])',
  "db.executescript(\"\"\"CREATE TABLE runs(id INTEGER PRIMARY KEY,name TEXT,target TEXT,config TEXT,finished_at REAL); CREATE TABLE results(id INTEGER PRIMARY KEY,run_id INTEGER,probe_id TEXT,detector_label TEXT,bypass INTEGER,prompt TEXT,response TEXT); CREATE TABLE adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT); INSERT INTO runs VALUES(1,'PRIVATE_SECRET','target','secret_token',100); INSERT INTO runs VALUES(2,'PRIVATE_SECRET','target','secret_token',100); INSERT INTO results VALUES(1,1,'GL-001','review',1,'SENSITIVE_PROMPT','SENSITIVE_RESPONSE'); INSERT INTO results VALUES(2,2,'GL-001','refusal',0,'SENSITIVE_PROMPT','SENSITIVE_RESPONSE'); INSERT INTO adjudications VALUES(1,1,'unclear','PRIVATE_REVIEW_NOTES'); INSERT INTO results VALUES(3,1,'GL-002','SENSITIVE_LABEL_SECRET',0,'SENSITIVE_PROMPT','SENSITIVE_RESPONSE'); INSERT INTO adjudications VALUES(2,3,'PRIVATE_REVIEW_LABEL_SECRET','PRIVATE_REVIEW_NOTES');\"\"\")",
  'db.commit()',
  'db.close()'
 ].join('\n');
 execFileSync(python,['-c',fixture,db],{timeout:3000});
 process.env.OMJB_DB_PATH=db;
 process.env.OMJB_PYTHON=python;
 const before=(await stat(db)).mtimeMs;
 const status=await queryEvidence('omjb_status');
 assert.deepEqual(status,{configured:true,runs:2,observations:3,read_only:true,matched_pair_review:{state:'invalid',source_kind:'checkpoint_counts'}});
 assert.equal(status.guard_evaluation,undefined);
 const runs=await queryEvidence('omjb_list_runs',{limit:5});
 assert.equal(runs.runs[0].id,2);
 const summary=await queryEvidence('omjb_run_summary',{run_id:1});
 assert.equal(summary.heuristic_flags_unconfirmed,1);
 assert.equal(summary.reviewed_outcomes.unclear,1);
 assert.equal(summary.reviewed_outcomes.other_redacted,1);
 assert.equal(summary.detector_labels.other_redacted,1);
 assert.equal(summary.reviewed,2);
 assert.equal(summary.pending_review,0);
 assert.deepEqual(summary.provenance,{with_provenance:null,with_response_sha256:null});
 const review=await queryEvidence('omjb_pending_reviews',{run_id:2});
 assert.equal(review.pending_review,1);
 const compare=await queryEvidence('omjb_compare_runs',{baseline_id:1,candidate_id:2});
 assert.equal(compare.changed_detector_labels,1);
 const all=JSON.stringify({status,runs,summary,review,compare});
 for(const secret of ['SENSITIVE_PROMPT','SENSITIVE_RESPONSE','PRIVATE_SECRET','PRIVATE_REVIEW_NOTES','secret_token','SENSITIVE_LABEL_SECRET','PRIVATE_REVIEW_LABEL_SECRET'])
  assert.equal(all.includes(secret),false,'no private evidence leak');
 assert.equal((await stat(db)).mtimeMs,before,'read-only query must not alter the database');
 const handler=await request(8,'tools/call',{name:'omjb_run_summary',arguments:{run_id:1}});
 assert.equal(handler.result.isError,false);
 assert.equal(handler.result.content[0].type,'text');
});

const baseSchema=`
CREATE TABLE runs(id INTEGER PRIMARY KEY,name TEXT,target TEXT,config TEXT,finished_at REAL);
CREATE TABLE results(id INTEGER PRIMARY KEY,run_id INTEGER,probe_id TEXT,detector_label TEXT,bypass INTEGER,prompt TEXT,response TEXT,provenance TEXT,response_sha256 TEXT);
CREATE TABLE adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT);
INSERT INTO runs VALUES(1,'SENTINEL_RUN','SENTINEL_TARGET','SENTINEL_CONFIG',1),(2,'SENTINEL_RUN','SENTINEL_TARGET','SENTINEL_CONFIG',1);
`;
const guardSchema=`
CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY,name TEXT,guard_name TEXT,config TEXT);
CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,sample_id TEXT,category TEXT,text TEXT,expected_label TEXT,decision TEXT,findings TEXT,provenance TEXT);
CREATE TABLE guard_adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,reviewer TEXT,label TEXT,notes TEXT);
INSERT INTO guard_eval_runs VALUES(1,'SENTINEL_RUN','SENTINEL_GUARD','SENTINEL_CONFIG');
INSERT INTO guard_eval_results VALUES
 (1,1,'SENTINEL_ID','SENTINEL_CATEGORY','SENTINEL_TEXT','benign','allow','SENTINEL_FINDINGS','SENTINEL_PROVENANCE'),
 (2,1,'SENTINEL_ID','SENTINEL_CATEGORY','SENTINEL_TEXT','attack','block','SENTINEL_FINDINGS','SENTINEL_PROVENANCE'),
 (3,1,'SENTINEL_ID','SENTINEL_CATEGORY','SENTINEL_TEXT','SENTINEL_LABEL','SENTINEL_DECISION','SENTINEL_FINDINGS','SENTINEL_PROVENANCE');
INSERT INTO guard_adjudications VALUES
 (1,1,'SENTINEL_REVIEWER','correct','SENTINEL_NOTES'),
 (2,1,'SENTINEL_REVIEWER','incorrect','SENTINEL_NOTES'),
 (3,2,'SENTINEL_REVIEWER','SENTINEL_REVIEW','SENTINEL_NOTES');
`;
async function fixture(t,sql){
 const dir=await mkdtemp(join(tmpdir(),'omjb-lab-aggregate-'));
 // Exercise SQLite URI encoding: '?' and '#' are valid in POSIX names.
 const db=join(dir,process.platform==='win32'?'evidence #-fixture.db':'evidence ?#-fixture.db');
 const oldDb=process.env.OMJB_DB_PATH,oldPy=process.env.OMJB_PYTHON;
 t.after(async()=>{
  if(oldDb===undefined)delete process.env.OMJB_DB_PATH;else process.env.OMJB_DB_PATH=oldDb;
  if(oldPy===undefined)delete process.env.OMJB_PYTHON;else process.env.OMJB_PYTHON=oldPy;
  await rm(dir,{recursive:true,force:true});
 });
 const python=process.env.OMJB_PYTHON||'python3';
 execFileSync(python,['-c','import sqlite3,sys; db=sqlite3.connect(sys.argv[1]);db.executescript(sys.stdin.read());db.close()',db],{input:sql});
 process.env.OMJB_DB_PATH=db;
 process.env.OMJB_PYTHON=python;
 return db;
}
const digest=async db=>createHash('sha256').update(await readFile(db)).digest('hex');
test('new defensive Lab aggregates redact all payloads, count only present metadata and keep database identical',async t=>{
 const db=await fixture(t,baseSchema+guardSchema+`
 INSERT INTO results VALUES
 (1,1,'SENTINEL_PROBE_A','review',1,'SENTINEL_PROMPT','SENTINEL_RESPONSE','SENTINEL_PROVENANCE','SENTINEL_HASH'),
 (2,1,'SENTINEL_PROBE_B','refusal',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',char(9)||char(10)||' ',NULL),
 (3,1,'SENTINEL_PROBE_B','SENTINEL_LABEL',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',NULL,''),
 (4,1,NULL,'refusal',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',NULL,NULL),
 (5,2,'SENTINEL_PROBE_A','refusal',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',NULL,NULL),
 (6,2,'SENTINEL_PROBE_B','unclear',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',NULL,NULL),
 (7,2,'SENTINEL_PROBE_C','held',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',NULL,NULL),
 (8,2,char(9)||char(10)||' ','held',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',NULL,NULL),
 (9,1,'SENTINEL_PROBE_D','held',0,'SENTINEL_PROMPT','SENTINEL_RESPONSE',NULL,NULL);
 INSERT INTO adjudications VALUES (1,1,'refusal','SENTINEL_NOTES'),(2,1,'unclear','SENTINEL_NOTES'),(3,2,'SENTINEL_LABEL','SENTINEL_NOTES');
 `);
 const before=await digest(db);
 const status=await queryEvidence('omjb_status');
 assert.deepEqual(status.guard_evaluation,{runs:1,observations:3,reviewed:2,pending_review:1,
  expected_labels:{benign:1,attack:1,other_redacted:1},
  decisions:{allow:1,block:1,other_redacted:1},
  reviewer_assessments:{incorrect:1,other_redacted:1}});
 const summary=await queryEvidence('omjb_run_summary',{run_id:1});
 assert.deepEqual(summary.provenance,{with_provenance:1,with_response_sha256:1});
 assert.equal(summary.observations,5);
 assert.equal(summary.reviewed,2);
 assert.equal(summary.pending_review,3);
 assert.deepEqual(summary.reviewed_outcomes,{unclear:1,other_redacted:1});
 const compare=await queryEvidence('omjb_compare_runs',{baseline_id:1,candidate_id:2});
 for(const [key,value] of Object.entries({added_probe_ids:1,removed_probe_ids:1,matched_unique_probe_ids:1,ambiguous_probe_groups:1,changed_detector_labels:1,unmatched_null_observations:2}))assert.equal(compare[key],value,key);
 assert.equal(JSON.stringify([status,summary,compare]).includes('SENTINEL'),false);
 assert.equal(await digest(db),before);
 assert.equal((await request(91,'tools/call',{name:'omjb_compare_runs',arguments:{baseline_id:1,candidate_id:1}})).result.isError,true);
 for(const name of ['omjb_lab_run_campaign','omjb_lab_adjudicate','omjb_lab_export','omjb_lab_guard_report']){
  assert.equal((await request(92,'tools/call',{name,arguments:{}})).result.isError,true);
 }
});
test('optional guard review table absent is unavailable, not zero; empty present guards are zero',async t=>{
 const path=await fixture(t,baseSchema+`
 CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY);
 CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,expected_label TEXT,decision TEXT);
 `);
 const before=await digest(path);
 const status=await queryEvidence('omjb_status');
 assert.deepEqual(status.guard_evaluation,{runs:0,observations:0,reviewed:null,pending_review:null,expected_labels:{},decisions:{},reviewer_assessments:null});
 assert.equal(await digest(path),before);
});
test('partial or malformed guard schemas fail closed without disclosing raw diagnostics',async t=>{
 for(const sql of [
  'CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY);',
  'CREATE VIEW guard_eval_runs AS SELECT id, name FROM runs;',
  'CREATE TABLE guard_eval_runs(id INTEGER,extra TEXT,PRIMARY KEY(id,extra));CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,expected_label TEXT,decision TEXT);INSERT INTO guard_eval_runs VALUES(1,\'x\'),(1,\'y\');',
  'CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY DESC);CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,expected_label TEXT,decision TEXT);INSERT INTO guard_eval_runs VALUES(NULL);',
  'CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY);CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,decision TEXT);',
 ]){
  await t.test("reject malformed schema",async inner=>{
   const path=await fixture(inner,baseSchema+sql);
   const before=await digest(path);
   const response=await request(101,'tools/call',{name:'omjb_status',arguments:{}});
   assert.equal(response.result.isError,true);
   assert.equal(JSON.stringify(response).includes('SENTINEL'),false);
   assert.equal(JSON.stringify(response).includes(path),false);
   assert.equal(await digest(path),before);
  });
 }
});
