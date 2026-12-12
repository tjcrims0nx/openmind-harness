'use strict';
const assert=require('node:assert/strict');
const {mkdtemp,mkdir,rm,writeFile,readFile}=require('node:fs/promises');
const {join,isAbsolute}=require('node:path');
const {tmpdir}=require('node:os');
const {_electron}=require('playwright-core');
const {nativeAction}=require('./smoke-native-file-picker.cjs');
const stage=name=>console.log('OMH_INSTALLED_PYTHON_STAGE='+name);
async function main(){
 assert.ok(['linux','win32'].includes(process.platform));
 assert.ok(isAbsolute(process.env.OMH_TEST_APP||''));
 assert.match(process.env.OMH_TEST_COMMIT||'',/^[a-f0-9]{40}$/);
 assert.match(process.env.OMH_TEST_PACKAGE_SHA256||'',/^[a-f0-9]{64}$/);
 const root=await mkdtemp(join(tmpdir(),'omh-python-installed-'));
 const profile=join(root,'profile');
 const fixture=join(root,'host-private.txt');
 const env={...Object.fromEntries(Object.entries(process.env).filter(([name])=>
  /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|LANG|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|TMP|TEMP)$/i.test(name))),
  OMH_WORKSPACE:join(root,'workspace'),OMH_STATE_DIR:join(root,'state')};
 let app;
 try{
  await writeFile(fixture,'host-only',{mode:0o600,flag:'wx'});
  app=await _electron.launch({executablePath:process.env.OMH_TEST_APP,env,
   args:['--disable-gpu','--user-data-dir='+profile,...(process.platform==='linux'?['--password-store=gnome-libsecret']:[])],timeout:45000});
  for(const stream of [app.process().stdout,app.process().stderr]){
   let pending='';
   stream?.on('data',chunk=>{
    pending+=chunk.toString();
    for(const line of pending.split(/\r?\n/).slice(0,-1)){
     const probeCounts=/^OMH_WINDOWS_PYTHON_READINESS=unexpected-probe-output \{"stdoutMatches":(?:true|false),"stdoutBytes":\d{1,6},"stderrBytes":\d{1,6}\}$/;
     if(/^OMH_WINDOWS_PYTHON_READINESS=[A-Za-z0-9_-]+(?: child-exit=\d+)?(?: stage=[A-Za-z-]+)?$/.test(line)||probeCounts.test(line))console.log(line);
    }
    pending=pending.split(/\r?\n/).at(-1).slice(-300);
   });
  }
  const page=await app.firstWindow();
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  const panel=page.getByRole('region',{name:'Local Python analysis',exact:true});
  const code=panel.getByRole('textbox',{name:'Python code'});
  const run=panel.getByRole('button',{name:'Review and run Python'});
  const journal=join(profile,'python-run-audit','python-audit.json');
  stage('verify-local-python-panel-ready');
  const readiness=await page.evaluate(async()=>{
   const api=window.omhDesktopPython;
   return {api:typeof api?.available==='function',available:api?await api.available():false};
  });
  console.log('OMH_INSTALLED_PYTHON_READINESS='+JSON.stringify(readiness));
  if(!readiness.available&&process.platform==='win32'){
   const facts=await app.evaluate(({app,safeStorage})=>{
    const {existsSync}=process.getBuiltinModule('node:fs');
    const {join}=process.getBuiltinModule('node:path');
    return {packaged:app.isPackaged,secureStorage:safeStorage.isEncryptionAvailable(),
     manifest:existsSync(join(process.resourcesPath,'app.asar','python-wasi-manifest.json')),
     job:existsSync(join(process.resourcesPath,'python-wasi-runtime','python-wasi-job.exe'))};
   });
   console.log('OMH_INSTALLED_PYTHON_PACKAGE='+JSON.stringify(facts));
  }
  assert.deepEqual(readiness,{api:true,available:true});
  stage('native-consent-cancel');
  await code.fill('print("cancelled code must not run")');
  await run.click();
  await nativeAction(app,'Run Python locally?','Cancel');
  await panel.getByText('Python execution canceled.',{exact:true}).waitFor();
  assert.deepEqual(JSON.parse(await readFile(journal,'utf8')).records.map(r=>r.event),['denied']);
  stage('native-consent-allow-and-isolation');
  await code.fill('import os\nassert not os.path.exists('+JSON.stringify(fixture)+')\nprint(sum([10,20,12]))');
  await run.click();
  await nativeAction(app,'Run Python locally?','Run Python');
  await panel.getByText('Python finished. Nothing was sent to a provider.',{exact:true}).waitFor();
  assert.equal((await panel.getByLabel('Standard output').textContent()).trim(),'42');
  const raw=await readFile(journal,'utf8');
  const log=JSON.parse(raw);
  assert.deepEqual(log.records.map(r=>r.event),['denied','approved','started','completed']);
  assert.ok(log.records.every(r=>r.platform===process.platform&&Object.keys(r).sort().join(',')==='at,event,platform,previous,runId,sequence,tag'));
  assert.ok(!raw.includes(fixture)&&!raw.includes('cancelled code')&&!raw.includes('print('));
  assert.equal(await readFile(fixture,'utf8'),'host-only');
  stage('installed-output-budget');
  await code.fill('import sys\nfor _ in range(170):\n sys.stdout.write("x"*1024)\n sys.stdout.flush()\n sys.stderr.write("y"*1024)\n sys.stderr.flush()');
  await run.click();
  await nativeAction(app,'Run Python locally?','Run Python');
  await panel.getByText('Execution reached a resource limit.',{exact:true}).waitFor();
  assert.equal(await panel.getByRole('region',{name:'Python output'}).count(),0);
  stage('installed-stop-aborts-run');
  await code.fill('import time\ntime.sleep(30)');
  await run.click();
  await nativeAction(app,'Run Python locally?','Run Python');
  // Wait for the trusted broker to audit the run start, not merely modal close.
  const until=Date.now()+5000;
  while (JSON.parse(await readFile(journal,'utf8')).records.length<9 && Date.now()<until) {
   await new Promise(resolve=>setTimeout(resolve,60));
  }
  const started=JSON.parse(await readFile(journal,'utf8')).records;
  assert.equal(started.at(-1).event,'started');
  assert.equal(started.length,9);
  await panel.getByRole('button',{name:'Stop',exact:true}).click();
  await panel.getByText('Python execution canceled.',{exact:true}).waitFor();
  const end=JSON.parse(await readFile(journal,'utf8')).records;
  assert.deepEqual(end.slice(4).map(r=>r.event),['approved','started','resource-limit','approved','started','cancelled']);
  stage('installed-python-verified');
  await mkdir(process.env.OMH_TEST_OUTPUT,{recursive:true});
  await writeFile(join(process.env.OMH_TEST_OUTPUT,'native-python.json'),JSON.stringify({
   commit:process.env.OMH_TEST_COMMIT,installerSha256:process.env.OMH_TEST_PACKAGE_SHA256,
   nativeDeny:true,nativeApprove:true,result:true,sandboxFileDenial:true,auditMetadataOnly:true,outputLimit:true,stop:true
  })+'\n');
 }finally{
  try{await app?.close();}finally{await rm(root,{recursive:true,force:true});}
 }
}
main().catch(error=>{console.error('Installed Python verification failed: '+(error?.name==='TimeoutError'?'timed out':error?.code==='ERR_ASSERTION'?'assertion':'setup or native action'));process.exitCode=1;});
