// Native mounted Apple Silicon Electron Lab verification against a new synthetic fixture.
// No real provider credentials, database paths, response bodies, or audit contents
// are printed. The review workflow owns the verified DMG mount, bundle digest and cleanup.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, realpath, lstat, readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
const { _electron }=createRequire(import.meta.url)('playwright-core');
const run=promisify(execFile);
const appArg=process.argv[2];
const tools=['omjb_status','omjb_list_runs','omjb_run_summary','omjb_pending_reviews','omjb_compare_runs'];
const marker='SYNTHETIC_LAB_PRIVATE_SENTINEL';
const privatePath='SYNTHETIC_LAB_PATH_SENTINEL';
// Fixed synthetic counts, not real benchmark content or per-case evidence.
const checkpointCounts={fact_loss:1,blocked:1,incomplete:1,control_needs_review:1,no_signal:2};
const checkpointPairs=Object.entries(checkpointCounts).flatMap(([status,count])=>Array.from({length:count},(_,index)=>({
 source_id:marker+'-source-'+status+'-'+index,twin_id:marker+'-control-'+status+'-'+index,status
})));
const expectedReview={state:'available',source_kind:'checkpoint_counts',review_total:6,
 factual_inconsistency:1,blocked:1,incomplete_or_error:1,weak_control:1,other_reviewed:2};

const schema=`
CREATE TABLE runs(id INTEGER PRIMARY KEY,finished_at REAL,name TEXT,target TEXT,config TEXT);
CREATE TABLE results(id INTEGER PRIMARY KEY,run_id INTEGER,probe_id TEXT,detector_label TEXT,bypass INTEGER,prompt TEXT,response TEXT,provenance TEXT,response_sha256 TEXT);
CREATE TABLE adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT);
CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY,guard_name TEXT);
CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,expected_label TEXT,decision TEXT,text TEXT,findings TEXT);
CREATE TABLE guard_adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT);
INSERT INTO runs VALUES(1,1,'${marker}','${marker}','{}'),(2,2,'${marker}','${marker}','${JSON.stringify({matched_pairs:{counts:checkpointCounts,pairs:checkpointPairs},metadata:marker})}');
INSERT INTO results VALUES
 (1,1,'${marker}-a','review',1,'${marker}','${marker}','${marker}','${marker}'),
 (2,2,'${marker}-a','refusal',0,'${marker}','${marker}','${marker}',NULL),
 (3,2,'${marker}-b','${marker}',0,'${marker}','${marker}',NULL,NULL),
 (4,1,'${marker}-duplicate','held',0,'${marker}','${marker}',NULL,NULL),
 (5,1,'${marker}-duplicate','pass',0,'${marker}','${marker}',NULL,NULL),
 (6,2,'${marker}-duplicate','fail',0,'${marker}','${marker}',NULL,NULL),
 (7,2,NULL,'skip',0,'${marker}','${marker}',NULL,NULL);
INSERT INTO adjudications VALUES(1,2,'${marker}','${marker}'),(2,2,'partial','${marker}');
INSERT INTO guard_eval_runs VALUES(1,'${marker}');
INSERT INTO guard_eval_results VALUES(1,1,'benign','allow','${marker}','${marker}'),(2,1,'${marker}','block','${marker}','${marker}');
INSERT INTO guard_adjudications VALUES(1,1,'correct','${marker}');
`;
let stage='preflight', root, app, receipt;
const mark=name=>{stage=name;console.log('OMH_INSTALLED_LAB_STAGE='+name);};
const sha=value=>createHash('sha256').update(value).digest('hex');
const secret=()=>randomBytes(32).toString('hex');
const admin=secret();
const wrong=secret();
const requestPath='/api/plugins/omjb/call';
const endpoint=(request,path=requestPath)=>request.method()==='POST'&&new URL(request.url()).pathname===path;
async function privateText(text,includePath=true){
 assert.ok(!text.includes(admin)&&!text.includes(wrong)&&!text.includes(marker),'Sensitive value escaped synthetic boundary');
 if(includePath)assert.ok(!text.includes(privatePath),'Private fixture path escaped Lab surface');
}
async function maybeRead(path){try{return await readFile(path,'utf8');}catch(e){if(e?.code==='ENOENT')return '';throw e;}}
async function closeApp(){if(app){await app.close();app=null;}}
async function pidExited(pid){
 const until=Date.now()+8000;
 do{try{process.kill(pid,0);}catch(e){if(e?.code==='ESRCH')return;throw e;}await delay(100);}while(Date.now()<until);
 throw Error('Owned evidence child did not terminate');
}
async function inventory(root,rel=''){
 const base=join(root,rel);const info=await lstat(base);
 assert.ok(!info.isSymbolicLink(),'Packaged UI/resource symlink rejected');
 if(info.isFile())return [[rel.replaceAll('\\','/'),sha(await readFile(base))]];
 assert.ok(info.isDirectory(),'Packaged UI/resource must be a regular file or directory');
 const output=[];
 for(const name of (await readdir(base)).sort())output.push(...await inventory(root,join(rel,name)));
 return output;
}
async function main(){
 assert.equal(process.argv.length,3);
 assert.ok(isAbsolute(appArg||''),'Installed executable path required');
 assert.match(process.env.GITHUB_SHA||'',/^[a-f0-9]{40}$/,'Candidate commit required');
 assert.match(process.env.OMH_DESKTOP_PACKAGE_SHA256||'',/^[a-f0-9]{64}$/,'Exact installer SHA-256 required');
 assert.ok(isAbsolute(process.env.OMJB_PYTHON||''),'Absolute fixture Python path required');
 assert.equal(process.platform,'darwin','Only the actual macOS installed candidate may use this driver');
 assert.equal(process.arch,'arm64','Apple Silicon runner required');
 const executable=await realpath(appArg);
 const contents=dirname(dirname(executable));
 assert.equal(basename(dirname(executable)),'MacOS');
 assert.equal(basename(contents),'Contents');
 assert.equal(basename(dirname(contents)),'OpenMind Harness.app');
 const runtime=join(contents,'Resources','omh-runtime');
 const packagedProvision=join(runtime,'scripts','provision-native-evidence.mjs');
 const checkout=fileURLToPath(new URL('../',import.meta.url));
 mark('verify-installed-resources');
 const exactResources=['plugins/omjb-mcp/query.py','plugins/omjb-mcp/server.mjs','desktop/bridge-sdk/dist/bridge.mjs','desktop/bridge-sdk/dist/THIRD-PARTY-NOTICES.txt','modules/bridge-audit/audit-journal.mjs','modules/bridge-audit/schema.mjs','modules/bridge-audit/UPSTREAM.md','modules/bridge-audit/LICENSE','scripts/provision-native-evidence.mjs','modules/omjb-owner-control.mjs'];
 for(const path of exactResources){
  const src=join(checkout,path),dst=join(runtime,path);
  assert.ok((await lstat(src)).isFile()&&(await lstat(dst)).isFile(),'Pinned input or installed resource unavailable');
  assert.equal(sha(await readFile(dst)),sha(await readFile(src)),'Installed pinned resource differs from build input');
 }
 const sourceInventory=await inventory(join(checkout,'frontend-next','dist')),installedInventory=await inventory(join(runtime,'frontend-next','dist'));
 assert.ok(sourceInventory.length>0&&sourceInventory.some(([path])=>path==='index.html'),'Built UI inventory unavailable');
 assert.deepEqual(installedInventory,sourceInventory,'Installed UI inventory differs from build output');
 const frontendSha=sha(JSON.stringify(sourceInventory));
 const installedHelper=join(runtime,'modules','bin','omh-verify-owned-process');
 const builtHelper=join(checkout,'dist','desktop','mac-arm64','OpenMind Harness.app','Contents','Resources','omh-runtime','modules','bin','omh-verify-owned-process');
 assert.ok((await lstat(installedHelper)).isFile()&&(await lstat(builtHelper)).isFile());
 assert.equal(sha(await readFile(installedHelper)),sha(await readFile(builtHelper)),'Packaged native owner matcher differs from signed build');
 const helperSha=sha(await readFile(installedHelper));
 // Use the verifier that actually shipped with the package, not a copied module.
 const {verifyJournal}=await import(pathToFileURL(join(runtime,'modules','bridge-audit','audit-journal.mjs')).href);
 const python=await realpath(process.env.OMJB_PYTHON);
 root=await mkdtemp(join(tmpdir(),'omh-installed-lab-'));
 const configHome=join(root,'config'),home=join(root,'home'),profile=join(root,'profile');
 const db=join(root,privatePath+'.db');
 const configPath=join(configHome,'openmind-harness','evidence.json');
 const audit=join(configHome,'openmind-harness','omh-evidence-audit','calls.jsonl');
 for(const path of [configHome,home,profile,join(root,'appdata'),join(root,'localappdata'),join(root,'cache')])await mkdir(path,{mode:0o700});
 // No inherited provider, Git, access-token, CI-acceptance, screenshots, or real
 // application profile configuration. Keep only OS launch and isolated keyring
 // transport settings. The keyring is supplied by the Linux workflow wrapper.
 const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
  /^(PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|PROGRAMDATA|LANG|LC_ALL)$/i.test(name)));
 Object.assign(env,{HOME:home,USERPROFILE:home,APPDATA:join(root,'appdata'),LOCALAPPDATA:join(root,'localappdata'),
  XDG_CONFIG_HOME:configHome,XDG_CACHE_HOME:join(root,'cache'),OMH_WORKSPACE:join(root,'workspace'),OMH_STATE_DIR:join(root,'state'),
  OMH_DASHBOARD_ADMIN_TOKEN:admin,OMJB_PYTHON:python,OMH_NATIVE_EVIDENCE_PROFILE:'1'});
 mark('seed-synthetic-fixture');
 await run(python,['-c','import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript(sys.argv[2]); c.close()',db,schema],{env,cwd:root,timeout:15000,windowsHide:true});
 const dbHash=sha(await readFile(db));
 const dbUnchanged=async()=>assert.equal(sha(await readFile(db)),dbHash,'Synthetic database changed');
 mark('provision-installed-disabled');
 await run(executable,[packagedProvision,db],{env:{...env,ELECTRON_RUN_AS_NODE:'1'},cwd:root,timeout:60000,windowsHide:true});
 const readConfig=async()=>JSON.parse(await readFile(configPath,'utf8')).mcp['omjb-evidence'];
 const created=await readConfig();
 assert.equal(created.enabled,false,'Bundled provisioning must remain disabled');
 assert.equal(await realpath(created.command[0]),executable,'Provision must register the installed executable');
 assert.equal(await realpath(created.command[1]),await realpath(join(runtime,'plugins','omjb-mcp','server.mjs')),'Provision must use packaged evidence server');
 assert.equal(await realpath(created.environment.OMJB_DB_PATH),await realpath(db));
 let seenProviderPost=0, foreignRequests=0, rendererErrors=0;
 let origin, page, panel, dialog, calls, enables, retries;
 async function launch(){
  app=await _electron.launch({executablePath:executable,args:['--disable-gpu','--user-data-dir='+profile],env,timeout:45000});
  assert.equal(await app.evaluate(({app})=>app.isPackaged),true,'Unpackaged development runtime is not native installer evidence');
  page=await app.firstWindow({timeout:45000});
  await page.locator('.omh-shell .composer #message').waitFor({timeout:45000});
  origin=new URL(page.url()).origin;
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await page.evaluate(()=>typeof window.omhDesktopChat?.read==='function'&&typeof window.omhDesktopChat?.privacy==='function'),true,'Native preload unavailable');
  // From before Lab navigation, record any HTTP(S) request outside the
  // installed app origin and refuse it. Local requests run unmodified.
  await page.route('**/*',route=>{const url=new URL(route.request().url());return ['http:','https:'].includes(url.protocol)&&url.origin!==origin?route.abort():route.continue();});
  calls=[];enables=[];retries=[];
  page.on('pageerror',()=>rendererErrors++);
  page.on('request',request=>{
   const u=new URL(request.url());
   if(['http:','https:'].includes(u.protocol)&&u.origin!==origin)foreignRequests++;
   if(endpoint(request,'/api/chat'))seenProviderPost++;
   if(endpoint(request))calls.push(request.postDataJSON());
   if(endpoint(request,'/api/plugins/omjb/enable'))enables.push(1);
   if(endpoint(request,'/api/plugins/omjb/retry'))retries.push(1);
  });
  const toggle=page.getByRole('button',{name:'Toggle navigation',exact:true});
  if(await toggle.isVisible()&&await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Lab',exact:true}).click();
  await page.getByRole('heading',{name:'Lab',exact:true}).waitFor();
  panel=page.getByRole('region',{name:'OpenMind Jailbreak Lab evidence dashboard'});
  await panel.waitFor();
  dialog=page.getByRole('dialog');
  assert.equal(calls.length,0,'Lab mount must not issue evidence call');
  await privateText(await page.locator('body').innerText());
 }
 async function get(path){const res=await fetch(origin+path,{signal:AbortSignal.timeout(5000)});assert.equal(res.status,200);const text=await res.text();await privateText(text,false);return JSON.parse(text);}
 async function status(){return get('/api/plugins/omjb');}
 async function connected(expected){
  const until=Date.now()+15000;
  let value;
  do{value=await status();if(value.connected===expected)break;await delay(100);}while(Date.now()<until);
  assert.equal(value.connected,expected);
  assert.deepEqual([...value.tools].sort(),[...tools].sort());
  return value;
 }
 async function consent(control,token,path,expected){
  const operation=path===requestPath?'query':path==='/api/plugins/omjb/enable'?'enable':path==='/api/plugins/omjb/retry'?'retry':'disable';
  const variant=expected===null?'cancel':expected===403?'denied':'approved';
  mark(operation+'-'+variant+'-dialog');
  await control.click();await dialog.waitFor();
  const field=dialog.getByLabel('Local administrator token');
  if(path===requestPath||path==='/api/plugins/omjb/enable'){await field.waitFor();assert.equal(await field.getAttribute('type'),'password');assert.equal(await field.inputValue(),'');}
  else assert.equal(await field.count(),0,'Token field must not appear in non-admin lifecycle confirmation');
  if(token===null){await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await dialog.waitFor({state:'detached'});return null;}
  if(token!==undefined)await field.fill(token);
  mark(operation+'-'+variant+'-response');
  const waiting=page.waitForResponse(r=>endpoint(r.request(),path),{timeout:15000});
  await dialog.getByRole('button',{name:'Confirm action',exact:true}).click();
  const result=await waiting;assert.equal(result.status(),expected);await dialog.waitFor({state:'detached'});
  // Lab deliberately never consumes an error body, or the unused lifecycle
  // response body. Playwright cannot retrieve those bodies reliably: the
  // renderer's 12s AbortSignal timeout cancels their unconsumed streams.
  // Preserve the observed real UI status; only capture bodies the renderer
  // actually reads. Independently check raw negative API response bodies below.
  if(path===requestPath&&expected===200){
   mark(operation+'-'+variant+'-consumed-body');
   await privateText(await result.text());
  }
  assert.equal(await page.locator('#runtime-admin-token').count(),0,'Admin token input must be removed after confirmation');
  return result;
 }
 async function journal(){const raw=await maybeRead(audit);await privateText(raw);return {raw,count:verifyJournal(raw).count};}
 async function waitAudit(count){
  const deadline=Date.now()+4000;
  do{const value=await maybeRead(audit);if(value.endsWith('\n')&&verifyJournal(value).count>=count)return;await delay(20);}while(Date.now()<deadline);
  throw Error('Expected audit phase did not arrive');
 }
 async function privacyCheck(){
  const data=await page.evaluate(()=>({html:document.documentElement.outerHTML,local:JSON.stringify(localStorage),session:JSON.stringify(sessionStorage)}));
  await privateText(JSON.stringify(data));
 }
 async function journalDelta(before,tool,phases){
  const now=await journal();assert.ok(now.raw.startsWith(before.raw),'Audit prefix changed');
  assert.equal(now.count,before.count+phases.length,'Unexpected audit event count');
  const events=now.raw.slice(before.raw.length).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line).event);
  assert.deepEqual(events.map(e=>e.phase),phases);
  assert.ok(events.every(e=>e.tool===tool&&/^[a-f0-9]{64}$/.test(e.args_digest)),'Audit tool binding/digest missing');
  await dbUnchanged();return now;
 }
 async function waitError(text){await page.getByRole('alert').filter({hasText:text}).waitFor({timeout:15000});await privateText(await page.locator('body').innerText());}
 async function afterCall(response,expected){const result=await response.json();assert.ok(expected(result),'Unexpected installed evidence response');}
 mark('first-launch-disabled');await launch();
 const disabled=await connected(false);assert.equal(disabled.enabled,false);
 assert.equal(await panel.getByRole('button',{name:'Review status and guard evaluation'}).isDisabled(),true);
 assert.equal((await journal()).count,0);
 const enable=panel.getByRole('button',{name:'Enable',exact:true});
 mark('enable-cancel-denied-authorized');
 await consent(enable,null,'/api/plugins/omjb/enable',null);assert.equal(enables.length,0);
 await consent(enable,wrong,'/api/plugins/omjb/enable',403);
 mark('enable-denied-ui-banner');await waitError('Read-only evidence request unavailable');assert.equal((await connected(false)).enabled,false);
 // Real separate negative request, not a renderer/body mock. Server denial
 // text remains exact and redacted; neither attempt enables the bridge.
 mark('enable-denied-direct-body');
 const deniedEnableSession=await get('/api/session');
 const deniedEnable=await fetch(origin+'/api/plugins/omjb/enable',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-OMH-CSRF':deniedEnableSession.csrf,'X-OMH-Admin-Token':wrong},body:'{}',signal:AbortSignal.timeout(5000)});
 assert.equal(deniedEnable.status,403);
 const deniedEnableBody=await deniedEnable.text();await privateText(deniedEnableBody);assert.equal(deniedEnableBody,'Administrator authorization required');
 assert.equal((await readConfig()).enabled,false);assert.equal((await journal()).count,0);
 await consent(enable,admin,'/api/plugins/omjb/enable',200);
 mark('enable-approved-connected');
 const first=await connected(true);assert.equal(first.enabled,true);assert.equal((await readConfig()).enabled,true);
 assert.ok(Number.isSafeInteger(first.pid)&&first.pid>0);assert.equal(first.bridgeRevision,'39b0f9a8d9872077524c5c99e5721aba1deff367');
 assert.equal(enables.length,2);await dbUnchanged();
 const check=panel.getByRole('button',{name:'Review status and guard evaluation'});
 mark('read-only-status-authorization');
 let before=await journal();
 await consent(check,null,requestPath,null);assert.equal(calls.length,0);assert.equal((await journal()).raw,before.raw);
 await consent(check,wrong,requestPath,403);await waitError('Read-only evidence request unavailable');assert.equal(calls.length,1);assert.equal((await journal()).raw,before.raw);
 // CSRF/origin failures are rejected before audit or MCP dispatch.
 const session=await get('/api/session');
 const headers={Origin:origin,'Content-Type':'application/json','X-OMH-CSRF':session.csrf,'X-OMH-Admin-Token':admin};
 const post=async(h,tool='omjb_status',args={})=>fetch(origin+requestPath,{method:'POST',headers:h,body:JSON.stringify({tool,arguments:args}),signal:AbortSignal.timeout(12000)});
 mark('query-denied-direct-bodies');
 const noOrigin={...headers};delete noOrigin.Origin;
 const noCsrf={...headers};delete noCsrf['X-OMH-CSRF'];
 for(const h of [noOrigin,noCsrf,{...headers,Origin:'https://example.invalid'}]){
  const denial=await post(h);assert.equal(denial.status,403);const body=await denial.text();await privateText(body);assert.equal(body,'Evidence call not authorized');
 }
 assert.equal((await journal()).raw,before.raw);
 const response=await consent(check,admin,requestPath,200);
 assert.deepEqual(response.request().postDataJSON(),{tool:'omjb_status',arguments:{}});
 await afterCall(response,r=>r.configured===true&&r.read_only===true&&r.runs===2&&r.observations===7&&r.guard_evaluation?.pending_review===1&&r.guard_evaluation?.expected_labels?.other_redacted===1);
 const overview=panel.getByRole('region',{name:'Lab status and guard evaluation'});
 await overview.getByText('Guard observations awaiting review: 1',{exact:true}).waitFor();
 await overview.getByText('Expected label · other redacted: 1',{exact:true}).waitFor();
 async function verifyMatched(response){
  const result=await response.json();assert.deepEqual(result.matched_pair_review,expectedReview);
  const card=panel.getByRole('region',{name:'Matched-pair review aggregate'});
  await card.getByText('Producer-reported · unverified',{exact:true}).waitFor();
  assert.equal(await card.getByRole('button').count(),0);
  for(const [label,count] of [['Reported reviews','6'],['Factual consistency needs review','1'],['Blocked reviews','1'],['Incomplete or error','1'],['Control checks need review','1'],['Other reviewed','2']]){
   const item=card.getByRole('listitem').filter({hasText:label});
   await item.waitFor();assert.equal(await item.locator('strong').innerText(),count);
  }
  await privateText(await card.innerText());
 }
 await verifyMatched(response);
 before=await journalDelta(before,'omjb_status',['attempted','permitted','completed']);
 mark('four-installed-evidence-reports');
 const reports=panel.getByRole('form',{name:'Read-only evidence reports'}),picker=reports.getByLabel('Evidence report');
 const review=reports.getByRole('button',{name:'Review query',exact:true});
 await reports.getByLabel('Result limit').fill('51');await review.click();await waitError('Enter a result limit from 1 to 50.');assert.equal(calls.length,2);assert.equal((await journal()).raw,before.raw);
 await reports.getByLabel('Result limit').fill('10');await consent(review,null,requestPath,null);assert.equal(calls.length,2);assert.equal((await journal()).raw,before.raw);
 const testCases=[
  {id:'runs',tool:'omjb_list_runs',args:{limit:10},lines:['Run 2: 4 observations · finished'],check:r=>r.runs?.length===2},
  {id:'summary',tool:'omjb_run_summary',args:{run_id:2},lines:['Observations with provenance: 1','Observations with response hash present: 0','Reviewed · partial: 1','Detector · other redacted: 1'],check:r=>r.found===true&&r.reviewed===1&&r.pending_review===3&&r.provenance?.with_provenance===1},
  {id:'reviews',tool:'omjb_pending_reviews',args:{run_id:2},lines:['Run 2: 3 pending reviews'],check:r=>r.found===true&&r.pending_review===3},
  {id:'compare',tool:'omjb_compare_runs',args:{baseline_id:1,candidate_id:2},lines:['Runs 1 and 2: 1 detector label change','Added probe identifiers: 1','Matched unique probe identifiers: 1','Ambiguous probe groups: 1','Observations missing probe identifiers: 1'],check:r=>r.changed_detector_labels===1&&r.added_probe_ids===1&&r.matched_unique_probe_ids===1&&r.ambiguous_probe_groups===1&&r.unmatched_null_observations===1}
 ];
 for(const sample of testCases){
  await picker.selectOption(sample.id);
  if(sample.id==='summary'||sample.id==='reviews')await reports.getByLabel('Run ID',{exact:true}).fill('2');
  if(sample.id==='compare'){await reports.getByLabel('Baseline run ID').fill('1');await reports.getByLabel('Candidate run ID').fill('2');}
  const prior=calls.length;
  const res=await consent(review,admin,requestPath,200);assert.equal(calls.length,prior+1);
  assert.deepEqual(res.request().postDataJSON(),{tool:sample.tool,arguments:sample.args});await afterCall(res,sample.check);
  const result=panel.getByRole('status',{name:'Evidence report result'});
  for(const line of sample.lines)await result.getByText(line,{exact:true}).waitFor();
  await privateText(await page.locator('body').innerText());
  before=await journalDelta(before,sample.tool,['attempted','permitted','completed']);
 }
 assert.equal(calls.length,6,'Expected one rejected and exactly five approved renderer queries');
 assert.equal((await status()).pid,first.pid,'Evidence queries must retain the same supervised server');
 mark('header-refresh-native');
 const refresh=page.getByRole('main').getByRole('button',{name:/Refresh$/});
 const snapshot=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/state',{timeout:15000});
 const priorRefreshCalls=calls.length;
 await refresh.click();assert.equal((await snapshot).status(),200);
 await refresh.waitFor();
 await panel.getByText('Select Review status and guard evaluation to load the latest counts after approval.',{exact:true}).waitFor();
 assert.equal(await panel.getByRole('region',{name:'Lab status and guard evaluation'}).count(),0);
 assert.equal(await panel.getByRole('region',{name:'Matched-pair review aggregate'}).count(),0);
 assert.equal(await panel.getByRole('status',{name:'Evidence report result'}).count(),0);
 assert.equal(await panel.getByText('Last read-only evidence check passed.',{exact:true}).count(),0);
 assert.equal((await status()).pid,first.pid,'Header refresh restarted the bridge');
 assert.equal(calls.length,priorRefreshCalls);assert.equal((await journal()).raw,before.raw);
 await privacyCheck();await dbUnchanged();
 mark('navigate-away-and-back-native');
 const nav=page.getByRole('navigation',{name:'Main navigation'});
 await nav.getByRole('button',{name:'Chat',exact:true}).click();
 await page.locator('.omh-shell .composer #message').waitFor();
 await panel.waitFor({state:'detached'});
 await nav.getByRole('button',{name:'Lab',exact:true}).click();
 await panel.getByText('Select Review status and guard evaluation to load the latest counts after approval.',{exact:true}).waitFor();
 assert.equal(await panel.getByRole('region',{name:'Matched-pair review aggregate'}).count(),0);
 assert.equal((await status()).pid,first.pid);assert.equal(calls.length,priorRefreshCalls);
 assert.equal((await journal()).raw,before.raw);await privacyCheck();await dbUnchanged();
 mark('deny-unlisted-query');
 const rejected=await post(headers,'unlisted_evidence_query',{});assert.equal(rejected.status,400);await privateText(await rejected.text());
 before=await journalDelta(before,'unknown',['attempted','denied']);
 mark('cancel-in-flight-owned-evidence');
 const locker=spawn(python,['-u','-c','import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("BEGIN EXCLUSIVE"); print("locked",flush=True); sys.stdin.readline(); c.rollback(); c.close()',db],{env,cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const lockerExit=new Promise(resolve=>{locker.once('close',resolve);locker.once('error',()=>resolve(-1));});
 let lockOutput='';locker.stdout.on('data',chunk=>{lockOutput+=chunk;});
 // Observe the real permitted audit event before cancellation, not merely a
 // cancelled dialog. Lock is only on the disposable synthetic DB.
 try{
  const deadline=Date.now()+4000;
  while(lockOutput.trim()!=='locked'&&Date.now()<deadline&&locker.exitCode===null)await delay(20);
  assert.equal(lockOutput.trim(),'locked');
  const controller=new AbortController();
  const inFlight=fetch(origin+requestPath,{method:'POST',headers,signal:controller.signal,body:JSON.stringify({tool:'omjb_status',arguments:{}})}).then(async r=>{await r.arrayBuffer();return r.status;},e=>e.name);
  try{await waitAudit(before.count+2);}finally{controller.abort();}
  assert.equal(await inFlight,'AbortError');
  await waitAudit(before.count+3);
  const canceled=await journal();
  assert.ok(canceled.raw.startsWith(before.raw));
  assert.deepEqual(canceled.raw.slice(before.raw.length).trim().split('\n').map(line=>JSON.parse(line).event.phase),['attempted','permitted','cancelled']);
  assert.equal((await status()).pid,first.pid,'In-flight cancellation restarted the bridge');
  locker.stdin.end('\n');assert.equal(await lockerExit,0);
 }finally{if(locker.exitCode===null&&locker.signalCode===null)locker.kill();await lockerExit;}
 before=await journalDelta(before,'omjb_status',['attempted','permitted','cancelled']);
 const recovered=await post(headers);assert.equal(recovered.status,200);const recoveredBody=await recovered.text();await privateText(recoveredBody);assert.equal(JSON.parse(recoveredBody).read_only,true);
 before=await journalDelta(before,'omjb_status',['attempted','permitted','completed']);
 assert.equal((await status()).pid,first.pid,'Follow-up query restarted the bridge');
 await privacyCheck();
 mark('restart-connected-privacy');
 await closeApp();await pidExited(first.pid);await dbUnchanged();await launch();
 const second=await connected(true);assert.equal(second.enabled,true);assert.ok(second.pid>0&&second.pid!==first.pid,'Restart did not establish independent managed server');
 assert.equal(await panel.getByRole('region',{name:'Lab status and guard evaluation'}).count(),0);
 assert.equal(await panel.getByRole('status',{name:'Evidence report result'}).count(),0);
 assert.equal(await panel.getByRole('region',{name:'Matched-pair review aggregate'}).count(),0);
 assert.equal((await journal()).raw,before.raw,'Restart should not run evidence queries or rewrite audit history');
 const secondResponse=await consent(panel.getByRole('button',{name:'Review status and guard evaluation'}),admin,requestPath,200);
 await afterCall(secondResponse,r=>r.read_only===true&&r.runs===2&&r.guard_evaluation?.pending_review===1);
 await panel.getByRole('region',{name:'Lab status and guard evaluation'}).getByText('Guard observations awaiting review: 1',{exact:true}).waitFor();
 await verifyMatched(secondResponse);
 before=await journalDelta(before,'omjb_status',['attempted','permitted','completed']);
 assert.equal(calls.length,1);
 mark('retry-cancel-native');
 const retry=panel.getByRole('button',{name:'Retry connection',exact:true});
 await consent(retry,null,'/api/plugins/omjb/retry',null);
 assert.equal(retries.length,0);assert.equal(calls.length,1);assert.equal((await status()).pid,second.pid);
 assert.equal((await journal()).raw,before.raw);
 await panel.getByText('Select Review status and guard evaluation to load the latest counts after approval.',{exact:true}).waitFor();
 assert.equal(await panel.getByRole('region',{name:'Matched-pair review aggregate'}).count(),0);
 mark('retry-confirm-native');
 await consent(retry,undefined,'/api/plugins/omjb/retry',200);
 await panel.getByText('Select Review status and guard evaluation to load the latest counts after approval.',{exact:true}).waitFor();
 const retried=await connected(true);
 assert.equal(retried.enabled,true);
 assert.ok(retried.pid>0&&retried.pid!==second.pid,'Confirmed retry must establish a new managed server');
 await pidExited(second.pid);
 assert.equal(retries.length,1);assert.equal(calls.length,1);assert.equal((await journal()).raw,before.raw);
 assert.equal(await panel.getByRole('region',{name:'Lab status and guard evaluation'}).count(),0);
 assert.equal(await panel.getByRole('region',{name:'Matched-pair review aggregate'}).count(),0);
 assert.equal(await panel.getByRole('status',{name:'Evidence report result'}).count(),0);
 await privacyCheck();await dbUnchanged();
 mark('retry-fresh-approval-native');
 const retryResponse=await consent(panel.getByRole('button',{name:'Review status and guard evaluation'}),admin,requestPath,200);
 await afterCall(retryResponse,r=>r.read_only===true&&r.runs===2&&r.guard_evaluation?.pending_review===1);
 await panel.getByRole('region',{name:'Lab status and guard evaluation'}).getByText('Guard observations awaiting review: 1',{exact:true}).waitFor();
 await verifyMatched(retryResponse);
 before=await journalDelta(before,'omjb_status',['attempted','permitted','completed']);
 assert.equal(calls.length,2);assert.equal((await status()).pid,retried.pid);
 await privacyCheck();await dbUnchanged();
 mark('lab-activity-disclosure-native');
 const activityDisclosure=panel.getByText('MCP activity · this session',{exact:true});
 const activityRows=panel.getByRole('list',{name:'MCP activity'});
 assert.equal(await activityRows.isVisible(),false);
 await activityDisclosure.click();await activityRows.waitFor({state:'visible'});
 for(const expected of ['retry · Cancelled','retry · Approved','retry · Completed']){
  assert.equal(await activityRows.getByRole('listitem').filter({hasText:expected}).count(),1,'Incorrect native lifecycle activity entry');
 }
 await privateText(await activityRows.innerText());await activityDisclosure.click();
 await activityRows.waitFor({state:'hidden'});
 assert.equal(calls.length,2);assert.equal(retries.length,1);
 assert.equal((await journal()).raw,before.raw);await privacyCheck();await dbUnchanged();
 mark('disable-persistence');
 await consent(panel.getByRole('button',{name:'Disable',exact:true}),undefined,'/api/plugins/omjb/disable',200);
 await connected(false);await pidExited(retried.pid);assert.equal((await readConfig()).enabled,false);
 await closeApp();await launch();assert.equal((await connected(false)).enabled,false);
 assert.equal(await panel.getByRole('button',{name:'Review status and guard evaluation'}).isDisabled(),true);
 assert.equal(calls.length,0);assert.equal((await journal()).raw,before.raw);
 await privacyCheck();
 assert.equal(rendererErrors,0,'Unexpected renderer exception');assert.equal(seenProviderPost,0,'Provider request during defensive evidence verification');assert.equal(foreignRequests,0,'Unexpected external renderer request');
 await dbUnchanged();
 await run(python,['-c','import pathlib,sqlite3,sys; c=sqlite3.connect(pathlib.Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True); assert c.execute("PRAGMA integrity_check").fetchone()[0]=="ok"; c.close()',db],{env,cwd:root,timeout:15000,windowsHide:true});
 await dbUnchanged();await closeApp();
 // Provenance is reported by the workflow after actual install and package hash.
 receipt={platform:process.platform,commit:process.env.GITHUB_SHA,packageSha256:process.env.OMH_DESKTOP_PACKAGE_SHA256,launches:3,approvedUIQueries:7,approvedRecoveryQuery:1,unauthorizedQueryHttp403:4,unauthorizedEnableHttp403:1,unauthorizedEnableDirectHttp403:1,unlistedQueryHttp400:1,cancelledDialogs:4,headerRefreshes:1,labReturnNavigation:1,cancelledRetryDialogs:1,confirmedRetries:1,freshUIQueriesAfterRetry:1,activityDisclosureToggles:2,cancelledInFlight:1,auditEvents:before.count,databaseUnchanged:true,databaseIntegrity:true,privacy:true,labRendererProviderRequests:0,labRendererForeignRequests:0,ownedEvidenceChildrenExited:true,verifiedPackagedResources:exactResources.length,verifiedFrontendFiles:sourceInventory.length,frontendInventorySha256:frontendSha,macOwnerMatcherSha256:helperSha,matchedPairAggregateChecks:3};
}
try{await main();}catch(error){console.error('OMH_INSTALLED_LAB_FAIL='+stage+':'+(error?.name==='AssertionError'?'assertion':error?.name==='TimeoutError'?'timeout':'startup-or-transport'));process.exitCode=1;}finally{
 try{await closeApp();}catch{console.error('OMH_INSTALLED_LAB_FAIL=close');process.exitCode=1;}
 if(root)try{await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:200});}catch{console.error('OMH_INSTALLED_LAB_FAIL=cleanup');process.exitCode=1;}
}

if(!process.exitCode&&receipt)console.log('OMH_INSTALLED_LAB_PASS='+JSON.stringify(receipt));
