import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,lstat,chmod,symlink,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {prepareOwnerLease,loadOwnerLease,ownerLeaseEnvironment,waitOwnerLeaseReady,recoverOwnerLease,releaseOwnerLease} from './omjb-owner-control.mjs';
import {evidenceOwnerId,evidenceChildEnvironment,EVIDENCE_OWNER_ARG} from './omjb-lifecycle.mjs';
const server=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'omh-private-owner-')),children=[];
 t.after(async()=>{
  for(const child of children){
   if(child.exitCode===null&&child.signalCode===null){child.stdin.end();await Promise.race([once(child,'exit'),delay(1000)]);}
   // Test-only cleanup of a direct fixture's actual ChildProcess, not a PID.
   if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit');}
  }
  await rm(root,{recursive:true,force:true});
 });
 async function reserve(name){
  const profile=join(root,name);await mkdir(profile,{mode:0o700});
  const pidFile=join(profile,'omh-evidence-mcp.pid'),owner=evidenceOwnerId(join(profile,'evidence.json'));
  return {pidFile,owner,lease:await prepareOwnerLease(pidFile,owner)};
 }
 async function start(r){
  const env={...evidenceChildEnvironment(process.env),...ownerLeaseEnvironment(r.lease)};
  const child=spawn(process.execPath,[server,EVIDENCE_OWNER_ARG+'='+r.owner],{stdio:['pipe','pipe','pipe'],env});
  children.push(child);await once(child,'spawn');
  const ready=await waitOwnerLeaseReady(r.lease);assert.equal(ready.pid,child.pid);return child;
 }
 async function ping(child){
  const lines=createInterface({input:child.stdout});
  try{
   const answer=once(lines,'line');child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
   const result=await Promise.race([answer,delay(1000).then(()=>null)]);
   assert.ok(result);assert.deepEqual(JSON.parse(result[0]),{jsonrpc:'2.0',id:1,result:{}});
  }finally{lines.close();}
 }
 return {root,reserve,start,ping};
}
test('private lease is exclusive, private, and incomplete enrollment fails closed',async t=>{
 const {reserve}=await fixture(t),r=await reserve('one');
 assert.equal((await lstat(r.lease.dir)).mode&0o777,0o700);
 assert.equal((await lstat(join(r.lease.dir,'instance.json'))).mode&0o777,0o600);
 assert.deepEqual(Object.keys(ownerLeaseEnvironment(r.lease)).sort(),['OMH_EVIDENCE_OWNER_CONTROL_DIR','OMH_EVIDENCE_OWNER_CONTROL_ID']);
 await assert.rejects(prepareOwnerLease(r.pidFile,r.owner),/ownership is indeterminate/);
 await assert.rejects(recoverOwnerLease(r.lease,{readyTimeout:100}),/ownership is indeterminate/);
 assert.ok(await loadOwnerLease(r.pidFile,r.owner));
});
test('genuine read-only child exits cooperatively while stdin remains open',async t=>{
 const {reserve,start,ping}=await fixture(t),r=await reserve('one'),child=await start(r);
 await ping(child);assert.equal(child.stdin.writableEnded,false);
 const exited=once(child,'exit');await recoverOwnerLease(r.lease);assert.deepEqual(await exited,[0,null]);
 assert.equal(child.exitCode,0);assert.ok(await readFile(join(r.lease.dir,'closed.json')));
 await releaseOwnerLease(r.lease);assert.equal(await loadOwnerLease(r.pidFile,r.owner),null);
});
test('forged and cross-instance stop records cannot stop a different live child',async t=>{
 const {reserve,start,ping}=await fixture(t),a=await reserve('a'),b=await reserve('b');
 const ac=await start(a),bc=await start(b);await ping(ac);await ping(bc);
 const wrong=join(b.lease.dir,'stop.json');
 await writeFile(wrong,JSON.stringify({version:1,id:b.lease.id,kind:'stop',pid:bc.pid,challenge:'a'.repeat(32),mac:'0'.repeat(64)}),{mode:0o600,flag:'wx'});
 await delay(300);assert.equal(bc.exitCode,null);await ping(bc);
 await assert.rejects(recoverOwnerLease(b.lease,{exitTimeout:250}),/ownership is indeterminate/);
 await unlink(wrong);
 const aExit=once(ac,'exit');await recoverOwnerLease(a.lease);assert.deepEqual(await aExit,[0,null]);
 // A genuine authenticated proof from another lease must also be rejected.
 await writeFile(wrong,await readFile(join(a.lease.dir,'stop.json')),{mode:0o600,flag:'wx'});
 await delay(300);assert.equal(bc.exitCode,null);await ping(bc);await unlink(wrong);
 const bExit=once(bc,'exit');await recoverOwnerLease(b.lease);assert.deepEqual(await bExit,[0,null]);
 await releaseOwnerLease(a.lease);await releaseOwnerLease(b.lease);
});
test('owner secret records reject permissive modes and symlink substitution without following them',async t=>{
 const {reserve,root}=await fixture(t),r=await reserve('one'),record=join(r.lease.dir,'instance.json');
 await chmod(record,0o644);await assert.rejects(loadOwnerLease(r.pidFile,r.owner),/ownership is indeterminate/);
 await chmod(record,0o600);const content=await readFile(record);await unlink(record);
 const foreign=join(root,'foreign.json');await writeFile(foreign,content,{mode:0o600,flag:'wx'});await symlink(foreign,record);
 await assert.rejects(loadOwnerLease(r.pidFile,r.owner),/ownership is indeterminate/);
 assert.ok((await lstat(record)).isSymbolicLink());assert.ok((await readFile(foreign)).equals(content));
});

test('concurrent retirement cannot remove a replacement instance reservation',async t=>{
 const {reserve,start,root}=await fixture(t),r=await reserve('one'),child=await start(r);
 const exited=once(child,'exit');await recoverOwnerLease(r.lease);assert.deepEqual(await exited,[0,null]);
 const unrelated=join(root,'unrelated-telemetry-target.txt');await writeFile(unrelated,'untouched',{mode:0o600});
 await symlink(unrelated,r.pidFile);
 await assert.rejects(releaseOwnerLease(r.lease),/ownership is indeterminate/);
 assert.ok((await lstat(r.pidFile)).isSymbolicLink());assert.equal(await readFile(unrelated,'utf8'),'untouched');
 await unlink(r.pidFile);await writeFile(r.pidFile,'wrong record',{mode:0o600});
 await assert.rejects(releaseOwnerLease(r.lease),/ownership is indeterminate/);
 assert.equal(await readFile(r.pidFile,'utf8'),'wrong record');
 await unlink(r.pidFile);await writeFile(r.pidFile,child.pid+'\n'+r.owner+'\n',{mode:0o600});
 const results=await Promise.allSettled([releaseOwnerLease(r.lease),releaseOwnerLease(r.lease)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 await assert.rejects(readFile(r.pidFile),/ENOENT/);
 const next=await prepareOwnerLease(r.pidFile,r.owner);
 await assert.rejects(releaseOwnerLease(r.lease),/ownership is indeterminate/);
 assert.equal((await loadOwnerLease(r.pidFile,r.owner)).id,next.id);
});
