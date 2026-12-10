/** Real installer acceptance on Windows/Linux, using a disposable user profile. */
import assert from 'node:assert/strict';
import {spawnSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm,rmdir,lstat,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const temp=await mkdtemp(join(tmpdir(),'OMH install #'));
const workspace=join(temp,'workspace'),dest=join(temp,'native runtime');
const old=join(temp,'config','opencode','opencode.json');
const env={...process.env,HOME:temp,USERPROFILE:temp,LOCALAPPDATA:join(temp,'local'),XDG_CONFIG_HOME:join(temp,'config'),XDG_DATA_HOME:join(temp,'data'),OMH_NATIVE_INSTALL_DIR:dest,OMH_WORKSPACE:workspace,OMH_STATE_DIR:join(workspace,'.omh'),OMH_DASHBOARD_PORT:'0'};
const installer=join(root,'scripts','install-native-runtime.mjs');
function run(command,args,{fail=false}={}){
 const r=spawnSync(command,args,{cwd:workspace,env,encoding:'utf8',timeout:180000});
 if(r.error)throw r.error;
 if(fail){assert.notEqual(r.status,0,'Expected command to reject');return r;}
 assert.equal(r.status,0,r.stderr);
 return r.stdout;
}
try{
 await mkdir(workspace);await mkdir(dirname(old),{recursive:true});
 const sentinel='existing unrelated config, never migrate automatically';
 await writeFile(old,sentinel);
 const marker='installed runtime actual fixture';await writeFile(join(workspace,'fixture.txt'),marker);
 assert.equal(run(process.execPath,[installer,'--dry-run']).trim(),dest);
 await assert.rejects(lstat(dest),{code:'ENOENT'});
 const setup=process.platform==='win32'?['pwsh',['-NoProfile','-File',join(root,'windows-setup.ps1'),'-NoLaunch']]:['bash',[join(root,'linux-setup.sh'),'--no-launch']];
 run(...setup);
 assert.equal(run(process.execPath,[installer,'--check']).trim(),dest);
 assert.equal(await readFile(old,'utf8'),sentinel);
 // Test the actual shipped provisioning utility without enabling the evidence plugin.
 const provision=join(dest,'scripts','provision-native-evidence.mjs');
 const migrate=join(dest,'scripts','migrate-evidence-audit.mjs');
 const db=join(temp,'evidence.db');
 await writeFile(db,'');
 const nativePath=run(process.execPath,[provision,db]).trim();
 const nativeBytes=await readFile(nativePath);
 const native=JSON.parse(nativeBytes.toString('utf8')).mcp['omjb-evidence'];
 assert.equal(native.enabled,false);
 assert.deepEqual(native.command,[process.execPath,join(dest,'plugins','omjb-mcp','server.mjs')]);
 assert.equal(native.environment.OMJB_DB_PATH,await realpath(db));
 run(process.execPath,[provision,db],{fail:true});
 assert.deepEqual(await readFile(nativePath),nativeBytes);
 run(process.execPath,[migrate],{fail:true});
 assert.equal(await readFile(old,'utf8'),sentinel);
 assert.match(await readFile(join(dest,'modules','bridge-audit','UPSTREAM.md'),'utf8'),/Blackfrost/i);
 const runtime=join(dest,'scripts','omh-runtime.mjs');
 const status=JSON.parse(run(process.execPath,[runtime,'status']));
 assert.equal(status.workspace,workspace);
 // A separate real stdio invocation feeds input and checks the persisted task.
 const child=spawn(process.execPath,[join(dest,'scripts','omh-mcp.mjs')],{cwd:workspace,env,stdio:['pipe','pipe','inherit'],timeout:15000,killSignal:'SIGKILL'});
 let stdout='';child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>stdout+=chunk);
 const closed=once(child,'close');
 child.stdin.end([{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',clientInfo:{name:'native-install',version:'1'},capabilities:{}}},{jsonrpc:'2.0',method:'notifications/initialized'},{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'omh_queue_read',arguments:{path:'fixture.txt'}}}].map(x=>JSON.stringify(x)).join('\n')+'\n');
 assert.equal((await closed)[0],0);
 const replies=stdout.trim().split('\n').map(JSON.parse);
 assert.equal(replies[0].result.serverInfo.name,'omh-runtime');
 assert.equal(replies[1].result.isError,false);
 const queued=JSON.parse(replies[1].result.content[0].text);
 const completed=JSON.parse(run(process.execPath,[runtime,'task:run']));
 assert.equal(completed.id,queued.id);assert.equal(completed.status,'completed');assert.equal(completed.result,marker);
 // Exercise the shipped evidence server directly, without a provider or external registration.
 const evidenceEnv={...env};delete evidenceEnv.OMJB_DB_PATH;
 const evidence=spawnSync(process.execPath,[join(dest,'plugins','omjb-mcp','server.mjs')],{
  cwd:workspace,env:evidenceEnv,encoding:'utf8',timeout:15000,input:[
   {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}},
   {jsonrpc:'2.0',id:2,method:'tools/list'},
   {jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'omjb_status',arguments:{}}},
   {jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'evil_shell',arguments:{}}},
   {jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'omjb_status',arguments:{unexpected:1}}}
  ].map(x=>JSON.stringify(x)).join('\n')+'\n'
 });
 if(evidence.error)throw evidence.error;
 assert.equal(evidence.status,0,evidence.stderr);
 const responses=Object.fromEntries(evidence.stdout.trim().split('\n').map(line=>{const v=JSON.parse(line);return [v.id,v.result];}));
 assert.equal(responses[1].serverInfo.name,'openmind-jailbreak-lab-evidence');
 assert.deepEqual(responses[2].tools.map(t=>t.name),['omjb_status','omjb_list_runs','omjb_run_summary','omjb_pending_reviews','omjb_compare_runs']);
 assert.equal(responses[3].isError,false);
 assert.equal(JSON.parse(responses[3].content[0].text).configured,false);
 assert.equal(responses[4].isError,true);
 assert.equal(responses[5].isError,true);
 // Check must reject a missing installed bridge without repairing it or altering user configuration.
 const bridge=join(dest,'scripts','omh-mcp.mjs');
 const bridgeBytes=await readFile(bridge);
 const manifestBeforeCheck=await readFile(join(dest,'.omh-native-install.json'));
 await rm(bridge);
 run(process.execPath,[installer,'--check'],{fail:true});
 await assert.rejects(lstat(bridge),{code:'ENOENT'});
 assert.deepEqual(await readFile(join(dest,'.omh-native-install.json')),manifestBeforeCheck);
 assert.equal(await readFile(old,'utf8'),sentinel);
 await writeFile(bridge,bridgeBytes,{flag:'wx'});
 assert.equal(run(process.execPath,[installer,'--check']).trim(),dest);
 console.log('PASS: installed evidence tool boundary and non-mutating missing-bridge verification.');
 const app=spawn(process.execPath,[join(dest,'scripts','omh-dashboard.mjs')],{cwd:workspace,env,stdio:['ignore','pipe','inherit'],timeout:20000,killSignal:'SIGKILL'});
 const stopped=once(app,'close');
 try{
  const url=await new Promise((resolve,reject)=>{
   let output='';app.stdout.setEncoding('utf8');
   app.stdout.on('data',chunk=>{output+=chunk;const match=output.match(/OpenMind Harness dashboard at (http:\/\/127\.0\.0\.1:\d+)/);if(match)resolve(match[1]);});
   app.once('error',reject);app.once('close',()=>reject(Error('Dashboard did not start')));
  });
  const page=await fetch(url+'/',{signal:AbortSignal.timeout(5000)});assert.equal(page.status,200);
  assert.match(await page.text(),/<html/i);
  for(const route of ['/classic','/dashboard.js'])assert.equal((await fetch(url+route)).status,404);
 }finally{if(app.exitCode===null&&app.signalCode===null)app.kill();await stopped;}
 // An existing destination must be rejected before packaging; preserve every
 // installed executable and the installation manifest, not just user data.
 const originalRuntime=await readFile(runtime);
 const originalManifest=await readFile(join(dest,'.omh-native-install.json'));
 const existing=run(process.execPath,[installer],{fail:true});
 assert.match(existing.stderr,/Install directory already exists/);
 assert.deepEqual(await readFile(runtime),originalRuntime);
 assert.deepEqual(await readFile(join(dest,'.omh-native-install.json')),originalManifest);
 assert.equal(run(process.execPath,[installer,'--check']).trim(),dest);
 assert.equal(await readFile(old,'utf8'),sentinel);
 assert.equal(await readFile(join(workspace,'fixture.txt'),'utf8'),marker);
 // Each retired path must be rejected individually by the actual installed
 // verifier. Remove only the test's injected file and recheck the original.
 for(const relative of ['opencode.json','modules/agent-runner.mjs','modules/opencode-session.mjs','scripts/install-omh-runtime.mjs','scripts/delete-env.sh','commands/delete-env.md','scripts/set-custom-endpoint.sh','commands/custom-endpoint.md','scripts/set-autonomy.sh','plugins/openmind-guard/index.js','eval/run.sh','scripts/antigravity-bridge.mjs','scripts/antigravity-login.mjs']){
  const injected=join(dest,relative);
  await assert.rejects(lstat(injected),{code:'ENOENT'});
  await mkdir(dirname(injected),{recursive:true});
  await writeFile(injected,'retired',{flag:'wx'});
  try{
   const rejected=run(process.execPath,[installer,'--check'],{fail:true});
   assert.match(rejected.stderr,/Retired component present/);
   assert.deepEqual(await readFile(join(dest,'.omh-native-install.json')),originalManifest);
   assert.equal(await readFile(old,'utf8'),sentinel);
  }finally{await rm(injected);}
 }
 // Remove empty directories created by the injected legacy files only.
 for(const relative of ['commands','plugins/openmind-guard','eval']){
  await rmdir(join(dest,relative));
 }
 assert.equal(run(process.execPath,[installer,'--check']).trim(),dest);
 console.log('PASS: actual native platform setup, preserved prior config, installed OpenUI, real MCP/worker, no overwrite, retired component rejected.');
}finally{await rm(temp,{recursive:true,force:true});}
