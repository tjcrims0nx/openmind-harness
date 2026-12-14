// CI-only fixture: no existing profile, real credentials or external provider.
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {isAbsolute,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {evidenceConfigPath,EVIDENCE_TOOLS} from '../modules/omjb-lifecycle.mjs';
import {createAuditCheckpoint,verifyAuditCheckpoint,verifyJournal} from '../modules/bridge-audit/audit-journal.mjs';

const { _electron }=createRequire(import.meta.url)('playwright-core');
const appPath=process.argv[2], output=process.argv[3];
assert.ok(isAbsolute(appPath)&&isAbsolute(output));
assert.match(process.env.GITHUB_SHA||'',/^[a-f0-9]{40}$/);
assert.match(process.env.OMH_DESKTOP_PACKAGE_SHA256||'',/^[a-f0-9]{64}$/);
assert.equal(process.env.OMH_NATIVE_EVIDENCE_PROFILE,'1');
assert.ok(process.env.XDG_CONFIG_HOME&&process.env.OMH_DASHBOARD_ADMIN_TOKEN&&process.env.OMJB_DB_PATH);
const audit=join(dirname(evidenceConfigPath()),'omh-evidence-audit','calls.jsonl');
const journalId='ci-omh-desktop-evidence';
const retained=await mkdtemp(join(tmpdir(),'omh-ci-signed-evidence-'));
const receiptPath=join(retained,'receipt.json');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const config=JSON.stringify({path:receiptPath,journalId,publicKey:publicKey.export({type:'spki',format:'pem'})});
const prior=await readFile(audit,'utf8');
const receipt=createAuditCheckpoint(prior,{journalId,privateKey});
assert.ok(receipt.count>0,'First native launch must seed a real journal');
verifyAuditCheckpoint(prior,{journalId,publicKey,receipt});
const sha=value=>createHash('sha256').update(value).digest('hex');
// Verify the exact verifier packaged beside the app, not just the source used
// by this test driver. The upstream audit revision is separate from the host's
// adapted, supervised stdio transport revision.
const installedAuditDir=join(dirname(appPath),'resources','omh-runtime','modules','bridge-audit');
const attribution=await readFile(join(installedAuditDir,'UPSTREAM.md'),'utf8');
const expectedAttribution=await readFile(new URL('../modules/bridge-audit/UPSTREAM.md',import.meta.url),'utf8');
assert.ok(attribution===expectedAttribution&&attribution.includes('Blackfrost-AI'),'Installed audit attribution does not match the release source');
const auditRevision=attribution.match(/blob\/([0-9a-f]{40})\/src\/audit-journal\.mjs/)?.[1];
const auditSha=attribution.match(/Journal SHA-256: `([0-9a-f]{64})`/)?.[1];
assert.ok(auditRevision&&auditSha,'Installed audit source revision and digest are required');
assert.equal(sha(await readFile(join(installedAuditDir,'audit-journal.mjs'))),auditSha,'Packaged audit verifier bytes do not match the pinned revision');
console.log('PASS: packaged signed audit verifier matches the pinned Bridge component '+auditRevision);
const results={};

async function check(variant,expectedStatus){
 console.log('OMH_SIGNED_AUDIT_STAGE='+variant);
 const env={...process.env,OMH_EVIDENCE_AUDIT_CHECKPOINT_STORE:config};
 delete env.OMH_DESKTOP_MCP_ACCEPTANCE;
 delete env.OMH_DESKTOP_SCREENSHOT_DIR;
 delete env.ELECTRON_RUN_AS_NODE;
 const before=await readFile(audit,'utf8');
 const databaseSha=sha(await readFile(process.env.OMJB_DB_PATH));
 const app=await _electron.launch({executablePath:appPath,args:['--disable-gpu','--user-data-dir='+join(process.env.XDG_CONFIG_HOME,'ci-signed-desktop-profile'),
  ...(process.platform==='linux'?['--password-store=gnome-libsecret']:[])],env,timeout:45000});
 try{
  const page=await app.firstWindow({timeout:45000});
  await page.locator('.omh-shell .composer #message').waitFor({timeout:45000});
  const origin=new URL(page.url()).origin;
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const get=path=>fetch(origin+path,{signal:AbortSignal.timeout(5000)});
  const until=Date.now()+15000;
  let status;
  do{
   const r=await get('/api/plugins/omjb');assert.equal(r.status,200);
   status=await r.json();
   if(!status.connected)await delay(100);
  }while(!status.connected&&Date.now()<until);
  assert.equal(status.connected,true,'Real evidence MCP must be connected');
  assert.deepEqual([...status.tools].sort(),[...EVIDENCE_TOOLS].sort());
  const sessionResponse=await get('/api/session');
  assert.equal(sessionResponse.status,200);
  const session=await sessionResponse.json();
  const response=await fetch(origin+'/api/plugins/omjb/call',{
   method:'POST',signal:AbortSignal.timeout(12000),
   headers:{Origin:origin,'Content-Type':'application/json','X-OMH-CSRF':session.csrf,
    'X-OMH-Admin-Token':process.env.OMH_DASHBOARD_ADMIN_TOKEN},
   body:JSON.stringify({tool:'omjb_status',arguments:{}})
  });
  assert.equal(response.status,expectedStatus);
  const after=await readFile(audit,'utf8');
  if(expectedStatus===200){
   const data=await response.json();
   assert.equal(data.read_only,true);
   assert.equal(data.runs,2);
   assert.ok(after.startsWith(before));
   assert.equal(verifyAuditCheckpoint(after,{journalId,publicKey,receipt}).count,verifyJournal(before).count+3);
   assert.deepEqual(after.slice(before.length).trim().split('\n').map(l=>JSON.parse(l).event.phase),['attempted','permitted','completed']);
  }else{
   assert.equal(await response.text(),'Evidence query unavailable');
   assert.ok(after===before,'A denied checkpoint must not append audit records');
  }
  const menu=page.getByRole('button',{name:'Toggle navigation',exact:true});
  if(await menu.isVisible()&&await menu.getAttribute('aria-expanded')==='false')await menu.click();
  await page.locator('#workspace-navigation').getByRole('button',{name:'Plugins',exact:true}).click();
  const panel=page.getByRole('region',{name:'OpenMind Jailbreak Lab evidence plugin'});
  await panel.getByText(/A signed audit receipt is required/).waitFor();
  const check=panel.getByRole('button',{name:'Check read-only evidence',exact:true});
  const isCall=request=>request.method()==='POST'&&new URL(request.url()).pathname==='/api/plugins/omjb/call';
  let requests=0;
  page.on('request',request=>{if(isCall(request))requests++;});
  await check.click();
  const dialog=page.getByRole('dialog',{name:'Check read-only evidence?'});
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  assert.equal(requests,0,'Cancelled operator check must not send a request');
  assert.ok(await readFile(audit,'utf8')===after,'Cancelled operator check must not append audit records');
  await check.click();
  await dialog.getByLabel('Local administrator token').fill(process.env.OMH_DASHBOARD_ADMIN_TOKEN);
  const responseWait=page.waitForResponse(res=>isCall(res.request()),{timeout:15000});
  await dialog.getByRole('button',{name:'Confirm action',exact:true}).click();
  const uiResponse=await responseWait;
  assert.equal(uiResponse.status(),expectedStatus);
  assert.equal(requests,1,'Exactly one approved operator check should reach the bridge');
  const uiAfter=await readFile(audit,'utf8');
  if(expectedStatus===200){
   await panel.getByRole('status').filter({hasText:'Last read-only evidence check passed.'}).waitFor();
   assert.ok(uiAfter.startsWith(after));
   assert.equal(verifyAuditCheckpoint(uiAfter,{journalId,publicKey,receipt}).count,verifyJournal(after).count+3);
   assert.deepEqual(uiAfter.slice(after.length).trim().split('\n').map(l=>JSON.parse(l).event.phase),['attempted','permitted','completed']);
  }else{
   await page.getByRole('alert').filter({hasText:'Evidence query unavailable'}).waitFor();
   assert.ok(uiAfter===after,'Blocked operator check must not append audit records');
  }
  assert.equal(sha(await readFile(process.env.OMJB_DB_PATH)),databaseSha,'Evidence database changed during signed receipt scenario');
  console.log('PASS: OpenUI operator evidence check '+variant+' status='+expectedStatus+'; database unchanged');
  results[variant]={status:response.status,auditPrefixPreserved:after.startsWith(before),queryRecorded:expectedStatus===200,
   operatorCheck:true,cancelNoRequest:true,databaseUnchanged:true};
 }finally{await app.close();}
}

try{
 await writeFile(receiptPath,JSON.stringify(receipt)+'\n',{mode:0o600,flag:'wx'});
 await check('valid-restart',200);
 await rename(receiptPath,receiptPath+'.saved');
 await check('missing',503);
 const other=generateKeyPairSync('ed25519');
 const invalid=createAuditCheckpoint(prior,{journalId,privateKey:other.privateKey});
 await writeFile(receiptPath,JSON.stringify(invalid)+'\n',{mode:0o600,flag:'wx'});
 await check('wrong-signer',503);
 await rm(receiptPath);
 await rename(receiptPath+'.saved',receiptPath);
 await check('restored-restart',200);
 await mkdir(output,{recursive:true});
 await writeFile(join(output,'signed-audit-acceptance.json'),JSON.stringify({
  platform:process.platform,commitSha:process.env.GITHUB_SHA,packageSha256:process.env.OMH_DESKTOP_PACKAGE_SHA256,
  auditRevision,auditVerifierSha256:auditSha,nonemptySignedPrefix:true,receiptSha256:sha(await readFile(receiptPath)),results
 },null,2)+'\n');
 console.log('PASS: installed evidence accepted valid signed prefix after restart and refused absent or invalid receipts');
}catch(error){
 console.error('Installed signed audit acceptance failed:',error.name,error.code||'assertion-or-startup');
 process.exitCode=1;
}finally{await rm(retained,{recursive:true,force:true});}
