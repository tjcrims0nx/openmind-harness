import {fileURLToPath} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const serverPath=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'omh-mcp-cancel-'));
 const db=join(root,'evidence.db');
 await writeFile(db,'');
 return {db,cleanup:()=>rm(root,{recursive:true,force:true})};
}
async function waitFor(fn,timeoutMs=5000){
 const deadline=Date.now()+timeoutMs;
 while(!await fn()){
  if(Date.now()>deadline)throw Error('timed out waiting for condition');
  await new Promise(resolve=>setTimeout(resolve,25));
 }
}
function isAlive(pid){try{process.kill(pid,0);return true;}catch{return false;}}
function pythonExecutable(){
 const installed=process.env.Python_ROOT_DIR && join(process.env.Python_ROOT_DIR,process.platform==='win32'?'python.exe':'bin/python3');
 const errors=[];
 for(const candidate of [...new Set([process.env.OMJB_PYTHON,installed,'python3','python'].filter(Boolean))]){
  try{
   const executable=execFileSync(candidate,['-c','import sys; print(sys.executable)'],{timeout:3000,encoding:'utf8',windowsHide:true}).trim();
   if(executable)return executable;
   errors.push('empty executable path');
  }catch(error){errors.push(String(error.code||error.name));}
 }
 throw Error('Python required for real cancellation test: '+errors.join(', '));
}

test('real MCP cancellation suppresses a blocked SQLite response and preserves subsequent calls', {timeout:15000},async t=>{
 const f=await fixture();
 t.after(f.cleanup);
 const python=pythonExecutable();
 // Real SQLite exclusive lock keeps the production query pending without
 // replacing the server, Python executable, or query implementation.
 const locker=spawn(python,['-u','-c',
  'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("CREATE TABLE runs(id INTEGER)"); c.execute("CREATE TABLE results(id INTEGER)"); c.commit(); c.execute("BEGIN EXCLUSIVE"); print("locked",flush=True); sys.stdin.readline(); c.rollback(); c.close()',f.db],
  {stdio:['pipe','pipe','pipe'],windowsHide:true});
 const lockerExit=new Promise(resolve=>locker.once('close',resolve));
 t.after(()=>{locker.kill();});
 let lockOutput='';
 locker.stdout.on('data',chunk=>{lockOutput+=chunk;});
 await waitFor(()=>lockOutput.includes('locked'));
 const server=spawn(process.execPath,[serverPath],{stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...process.env,OMJB_DB_PATH:f.db,OMJB_PYTHON:python}});
 const serverExit=new Promise(resolve=>server.once('close',resolve));
 t.after(()=>{server.kill();});
 const responses=[];
 let buffer='';
 server.stdout.on('data',chunk=>{
  buffer+=chunk;
  let i;
  while((i=buffer.indexOf('\n'))>=0){
   const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
   if(line.trim())responses.push(JSON.parse(line));
  }
 });
 const send=msg=>server.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
 send({id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}});
 await waitFor(()=>responses.some(r=>r.id===1));
 send({id:2,method:'tools/call',params:{name:'omjb_status',arguments:{}}});
 send({method:'notifications/cancelled',params:{requestId:2,reason:'Regression cancellation'}});
 send({id:3,method:'ping'});
 await waitFor(()=>responses.some(r=>r.id===3));
 locker.stdin.end('\n');
 assert.equal(await lockerExit,0);
 send({id:4,method:'tools/call',params:{name:'omjb_status',arguments:{}}});
 await waitFor(()=>responses.some(r=>r.id===4));
 const result=responses.find(r=>r.id===4).result;
 assert.equal(result.isError,false);
 assert.deepEqual(JSON.parse(result.content[0].text),{configured:true,runs:0,observations:0,read_only:true});
 server.stdin.end();
 assert.equal(await serverExit,0);
 assert.equal(responses.some(r=>r.id===2),false,'Cancelled query must not return a response');
});

test('real query abort waits for Python subprocess termination while SQLite remains locked', {timeout:15000},async t=>{
 const {startEvidenceQuery}=await import('../plugins/omjb-mcp/server.mjs');
 const f=await fixture();
 const python=pythonExecutable();
 const previous=Object.fromEntries(['OMJB_DB_PATH','OMJB_PYTHON'].map(k=>[k,process.env[k]]));
 Object.assign(process.env,{OMJB_DB_PATH:f.db,OMJB_PYTHON:python});
 const locker=spawn(python,['-u','-c',
  'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("CREATE TABLE runs(id INTEGER); CREATE TABLE results(id INTEGER);"); c.execute("BEGIN EXCLUSIVE"); print("locked",flush=True); sys.stdin.readline(); c.rollback(); c.close()',f.db],
  {stdio:['pipe','pipe','pipe'],windowsHide:true});
 const lockerExit=new Promise(resolve=>locker.once('close',resolve));
 const controller=new AbortController();
 let query;
 try{
  let output='';
  locker.stdout.on('data',chunk=>{output+=chunk;});
  await waitFor(()=>output.includes('locked'));
  const original=await readFile(f.db);
  query=startEvidenceQuery('omjb_status',{},controller.signal);
  const pid=query.child?.pid;
  assert.ok(Number.isInteger(pid)&&pid>0);
  assert.ok(isAlive(pid),'production Python query must start');
  const rejected=assert.rejects(query.result,/evidence query unavailable|evidence store unavailable/);
  controller.abort();
  await rejected;
  assert.equal(isAlive(pid),false,'cancelled Python subprocess must be gone before request settles');
  assert.ok(isAlive(locker.pid),'exclusive SQLite lock must still be held');
  locker.stdin.end('\n');
  assert.equal(await lockerExit,0);
  const next=startEvidenceQuery('omjb_status');
  assert.deepEqual(await next.result,{configured:true,runs:0,observations:0,read_only:true});
  assert.equal(isAlive(next.child.pid),false);
  assert.deepEqual(await readFile(f.db),original,'read-only queries must not modify the database');
 }finally{
  controller.abort();
  if(query)await query.result.catch(()=>{});
  if(locker.exitCode===null)locker.kill();
  await lockerExit;
  for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  await f.cleanup();
 }
});

test('real MCP bounds concurrent SQLite queries and remains responsive at capacity', {timeout:20000},async()=>{
 const f=await fixture();
 const python=pythonExecutable();
 const locker=spawn(python,['-u','-c',
  'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("CREATE TABLE runs(id INTEGER); CREATE TABLE results(id INTEGER);"); c.execute("BEGIN EXCLUSIVE"); print("locked",flush=True); sys.stdin.readline(); c.rollback(); c.close()',f.db],
  {stdio:['pipe','pipe','pipe'],windowsHide:true});
 const lockerExit=new Promise(resolve=>locker.once('close',resolve));
 let server,serverExit;
 try{
  let output='';
  locker.stdout.on('data',chunk=>{output+=chunk;});
  await waitFor(()=>output.includes('locked'));
  const original=await readFile(f.db);
  server=spawn(process.execPath,[serverPath],{stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...process.env,OMJB_DB_PATH:f.db,OMJB_PYTHON:python}});
  serverExit=new Promise(resolve=>server.once('close',resolve));
  const responses=[];
  let buffer='';
  server.stdout.on('data',chunk=>{
   buffer+=chunk;
   let i;
   while((i=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
    if(line.trim())responses.push(JSON.parse(line));
   }
  });
  const send=msg=>server.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  const call=id=>({jsonrpc:'2.0',id,method:'tools/call',params:{name:'omjb_status',arguments:{}}});
  send({id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}});
  await waitFor(()=>responses.some(r=>r.id===1));
  // Write the entire batch together while the real database is locked.
  server.stdin.write([2,3,4,5,6].map(id=>JSON.stringify(call(id))).join('\n')+'\n');
  send({id:7,method:'ping'});
  await waitFor(()=>responses.some(r=>r.id===6)&&responses.some(r=>r.id===7));
  assert.deepEqual(responses.find(r=>r.id===6).error,{code:-32000,message:'Evidence server busy; retry later'});
  assert.deepEqual(responses.find(r=>r.id===7).result,{});
  assert.equal(responses.some(r=>[2,3,4,5].includes(r.id)),false,'locked queries must still be pending');
  for(const requestId of [2,3,4,5])send({method:'notifications/cancelled',params:{requestId}});
  locker.stdin.end('\n');
  assert.equal(await lockerExit,0);
  // A cancelled request keeps its slot until its subprocess exits. Poll with
  // distinct IDs; an overload reply is acceptable only during that cleanup.
  let success;
  for(let id=8;id<28;id++){
   send(call(id));
   await waitFor(()=>responses.some(r=>r.id===id));
   const reply=responses.find(r=>r.id===id);
   if(reply.result){success=reply.result;break;}
   assert.equal(reply.error?.code,-32000);
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(success,'server must recover after cancellation');
  assert.equal(success.isError,false);
  assert.deepEqual(JSON.parse(success.content[0].text),{configured:true,runs:0,observations:0,read_only:true});
  assert.deepEqual(await readFile(f.db),original);
  server.stdin.end();
  assert.equal(await serverExit,0);
  assert.equal(responses.some(r=>[2,3,4,5].includes(r.id)),false);
 }finally{
  if(server){server.kill();await serverExit;}
  locker.kill();await lockerExit;
  await f.cleanup();
 }
});
