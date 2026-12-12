#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtemp,rm,readFile,mkdir,writeFile,access,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const target=process.argv[2]||process.platform;
const targets={linux:'linux',win32:'windows',android:'termux'};
if(!targets[target])throw Error('Unknown platform target');
const work=await mkdtemp(join(tmpdir(),'omh-portable-'));
const out=join(root,'dist','omh-runtime-'+targets[target]);
async function run(command,args,{cwd=work,env={}}={}){
 return await new Promise((resolve,reject)=>{
  const child=spawn(command,args,{cwd,env:{...process.env,OMH_WORKSPACE:work,OMH_STATE_DIR:join(work,'.omh'),...env},windowsHide:true});
  let stdout='',stderr='';
  child.stdout.on('data',b=>stdout+=b);
  child.stderr.on('data',b=>stderr+=b);
  child.once('error',reject);
  child.once('close',code=>code===0?resolve(stdout):reject(Error(command+' exited '+code+': '+stderr)));
 });
}
async function checkPackagedDashboard(){
 const linkedInstall=join(work,'current install #1');
 await symlink(out,linkedInstall,'junction');
 const child=spawn(process.execPath,[join(linkedInstall,'scripts','omh-dashboard.mjs')],{
  cwd:work,env:{...process.env,OMH_WORKSPACE:work,OMH_STATE_DIR:join(work,'.omh'),OMH_DASHBOARD_PORT:'0'},
  stdio:['ignore','pipe','inherit'],windowsHide:true,timeout:15000,killSignal:'SIGKILL'
 });
 const closed=once(child,'close');
 const lines=createInterface({input:child.stdout});
 try{
  for await(const line of lines){
   const ready=/^OpenMind Harness dashboard at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
   if(!ready)continue;
   const response=await fetch(ready[1]+'/api/chat',{signal:AbortSignal.timeout(5000)});
   if(response.status!==200 || !Array.isArray((await response.json()).providers)){
    throw Error('Packaged dashboard did not return its provider list');
   }
   return;
  }
  throw Error('Packaged dashboard exited before reporting its URL');
 }finally{
  lines.close();
  if(child.exitCode===null && child.signalCode===null)child.kill();
  await closed;
 }
}
try{
 await run(process.execPath,[join(root,'scripts','package-portable.mjs'),target],{cwd:root});
 await checkPackagedDashboard();
 if(target==='win32'&&process.platform==='win32'){
  await run(process.execPath,[join(root,'scripts','smoke-windows-execution.mjs'),join(out,'modules','sandbox.mjs')]);
 }
 const script=join(out,'scripts','omh-runtime.mjs');
 const status=JSON.parse(await run(process.execPath,[script,'status']));
 if(status.workspace!==work)throw Error('Workspace not isolated');
 const doctor=JSON.parse(await run(process.execPath,[script,'doctor']));
 if(typeof doctor!=='object'||doctor===null)throw Error('Invalid doctor result');
 // Validate the actual distribution, not only its source tree.
 for(const path of ['opencode.json','modules/agent-runner.mjs','modules/opencode-session.mjs','scripts/install-omh-runtime.mjs','dashboard','scripts/delete-env.sh','commands/delete-env.md','scripts/set-custom-endpoint.sh','commands/custom-endpoint.md','scripts/set-autonomy.sh','plugins/openmind-guard/index.js','eval/run.sh','scripts/antigravity-bridge.mjs','scripts/antigravity-login.mjs']){
  if(await access(join(out,path)).then(()=>true,()=>false))throw Error('Retired component shipped: '+path);
 }
 const marker='portable actual workspace read';
 await writeFile(join(work,'fixture.txt'),marker);
 const mcp=spawn(process.execPath,[join(out,'scripts','omh-mcp.mjs')],{
  cwd:work,env:{...process.env,OMH_WORKSPACE:work,OMH_STATE_DIR:join(work,'.omh')},
  stdio:['pipe','pipe','inherit'],windowsHide:true,timeout:15000,killSignal:'SIGKILL'
 });
 let output='';
 mcp.stdout.setEncoding('utf8');mcp.stdout.on('data',chunk=>output+=chunk);
 const mcpClosed=once(mcp,'close');
 mcp.stdin.end([
  {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',clientInfo:{name:'portable-smoke',version:'1'},capabilities:{}}},
  {jsonrpc:'2.0',method:'notifications/initialized'},
  {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'omh_queue_read',arguments:{path:'fixture.txt'}}}
 ].map(x=>JSON.stringify(x)).join('\n')+'\n');
 const [code]=await mcpClosed;
 if(code!==0)throw Error('Packaged MCP process failed');
 const replies=output.trim().split('\n').map(line=>JSON.parse(line));
 if(replies.length!==2||replies[0].result?.serverInfo?.name!=='omh-runtime'||replies[1].result?.isError!==false)
  throw Error('Packaged MCP did not initialize and queue the read');
 const task=JSON.parse(replies[1].result.content[0].text);
 const done=JSON.parse(await run(process.execPath,[script,'task:run']));
 if(done.id!==task.id||done.status!=='completed'||done.result!==marker)throw Error('Packaged worker did not return the actual queued file');

 if(target==='win32'){
  const result=await run('cmd.exe',['/d','/s','/c',join(out,'bin','omh.cmd'),'status']);
  if(!JSON.parse(result).workspace)throw Error('Windows launcher broken');
 } else if(target!=='android'){
  const result=await run('sh',[join(out,'bin','omh'),'status']);
  if(!JSON.parse(result).workspace)throw Error('Unix launcher broken');
 }
 console.log('Clean-workspace portable runtime smoke passed for '+target);
}finally{await rm(work,{recursive:true,force:true});}
