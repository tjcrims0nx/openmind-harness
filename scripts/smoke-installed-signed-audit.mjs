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
assert.ok(process.env.XDG_CONFIG_HOME&&process.env.OMH_DASHBOARD_ADMIN_TOKEN);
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
const results={};

async function check(variant,expectedStatus){
 console.log('OMH_SIGNED_AUDIT_STAGE='+variant);
 const env={...process.env,OMH_EVIDENCE_AUDIT_CHECKPOINT_STORE:config};
 delete env.OMH_DESKTOP_MCP_ACCEPTANCE;
 delete env.OMH_DESKTOP_SCREENSHOT_DIR;
 delete env.ELECTRON_RUN_AS_NODE;
 const before=await readFile(audit,'utf8');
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
  results[variant]={status:response.status,auditPrefixPreserved:after.startsWith(before),queryRecorded:expectedStatus===200};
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
  nonemptySignedPrefix:true,receiptSha256:sha(await readFile(receiptPath)),results
 },null,2)+'\n');
 console.log('PASS: installed evidence accepted valid signed prefix after restart and refused absent or invalid receipts');
}catch(error){
 console.error('Installed signed audit acceptance failed:',error.name,error.code||'assertion-or-startup');
 process.exitCode=1;
}finally{await rm(retained,{recursive:true,force:true});}
