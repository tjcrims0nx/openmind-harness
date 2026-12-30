import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat,rename,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EvidenceMcpClient,recoverMacLegacyRecord} from './omjb-lifecycle.mjs';

// Production Darwin legacy migration (also runnable on ordinary POSIX files).
// The predicate models only the separately tested OS process verdict.
async function legacyTestFile(t){
 const dir=await mkdtemp(join(tmpdir(),'omh-legacy-migration-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 return {dir,path:join(dir,'evidence.pid')};
}
test('legacy migration preserves exact historical PID records after retirement',async t=>{
 const {dir,path}=await legacyTestFile(t),owner='1a'.repeat(16);
 for(const bytes of ['999999','999999\n','999999\n'+owner,'999999\n'+owner+'\n']){
  await writeFile(path,bytes,{mode:0o600});
  const previous=new Set(await readdir(dir));
  await recoverMacLegacyRecord(path,pid=>pid===999999);
  await assert.rejects(readFile(path),{code:'ENOENT'});
  const fresh=(await readdir(dir)).filter(n=>!previous.has(n));assert.equal(fresh.length,1);
  assert.ok(fresh[0].startsWith('evidence.pid.legacy-archive-'));
  assert.equal((await stat(join(dir,fresh[0]))).mode&0o777,0o700);
  assert.equal(await readFile(join(dir,fresh[0],'original'),'utf8'),bytes);
 }
});
test('malformed PID records are preserved without any process lookup',async t=>{
 const {dir,path}=await legacyTestFile(t),owner='1a'.repeat(16);
 for(const bytes of ['', '0','1','-12','+12',' 12','12 ','042','1e2','0x20','20.0','2147483648',String(process.pid),
  '42\r\n','42\n\n','42\n'+owner+'\nextra','42\n'+owner+'\n\n','42\n'+owner.toUpperCase(),'42\n'+owner.slice(1),'42\0',
  Buffer.from([0x39,0xff]),'9'.repeat(129)]){
  const input=Buffer.from(bytes);await writeFile(path,input,{mode:0o600});
  let lookups=0;await assert.rejects(recoverMacLegacyRecord(path,()=>{lookups++;return true;}));
  assert.equal(lookups,0);assert.deepEqual(await readFile(path),input);assert.deepEqual(await readdir(dir),['evidence.pid']);
 }
});
test('same-size content edits and same-content replacement keep current records untouched',async t=>{
 const {dir,path}=await legacyTestFile(t);
 for(const replacement of [false,true]){
  await writeFile(path,'999990',{mode:0o600});let preservedIno;
  await assert.rejects(recoverMacLegacyRecord(path,async()=>{
   if(replacement){const fresh=join(dir,'new');await writeFile(fresh,'999990',{mode:0o600});await rename(fresh,path);}
   else await writeFile(path,'999991');
   preservedIno=(await stat(path,{bigint:true})).ino;return true;
  }));
  assert.equal((await stat(path,{bigint:true})).ino,preservedIno);
  assert.equal(await readFile(path,'utf8'),replacement?'999990':'999991');assert.deepEqual(await readdir(dir),['evidence.pid']);
 }
});
test('a disputed legacy record, unknown process or interrupted migration prevents launch',async t=>{
 const {dir,path}=await legacyTestFile(t);
 await writeFile(path,'999990',{mode:0o600});
 for(const verdict of [()=>false,()=>{throw Error('identity unavailable');}]){
  await assert.rejects(recoverMacLegacyRecord(path,verdict));assert.equal(await readFile(path,'utf8'),'999990');
 }
 await rename(path,path+'.backup');
 await mkdir(path+'.legacy-recovery',{mode:0o700});
 await rename(path+'.backup',join(path+'.legacy-recovery','original'));
 let seen=false;await assert.rejects(recoverMacLegacyRecord(path,()=>{seen=true;return true;}));
 assert.equal(seen,false);assert.equal(await readFile(join(dir,'evidence.pid.legacy-recovery','original'),'utf8'),'999990');
});
test('concurrent legacy recovery checks only one snapshot and retains the original bytes',async t=>{
 const {dir,path}=await legacyTestFile(t);await writeFile(path,'999990',{mode:0o600});
 let begin,finish;const entered=new Promise(r=>begin=r),go=new Promise(r=>finish=r);
 const first=recoverMacLegacyRecord(path,async()=>{begin();await go;return true;});
 await entered;
 try{await assert.rejects(recoverMacLegacyRecord(path,()=>assert.fail('second classification')));}finally{finish();}
 await first;
 const archives=await readdir(dir);assert.equal(archives.length,1);
 assert.equal(await readFile(join(dir,archives[0],'original'),'utf8'),'999990');
});

test('startup keeps malformed history, then migrates a valid dead record and connects the bundled service',async t=>{
 const {dir,path}=await legacyTestFile(t),config=join(dir,'evidence.json');
 const server=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));
 await writeFile(config,JSON.stringify({mcp:{'omjb-evidence':{type:'local',enabled:true,command:[process.execPath,server]}}}),{mode:0o600});
 const options={configPath:config,pidFile:path,maxRestarts:0};
 // On macOS this is the real platform. A Linux source run selects the Darwin
 // policy only in this isolated test process, not in the spawned Node service.
 const original=Object.getOwnPropertyDescriptor(process,'platform');
 if(process.platform!=='darwin')Object.defineProperty(process,'platform',{...original,value:'darwin'});
 t.after(()=>Object.defineProperty(process,'platform',original));
 await writeFile(path,'2147483647\ncorrupt-owner\n',{mode:0o600});
 const bad=new EvidenceMcpClient(options);
 assert.equal((await bad.start()).state,'failed');assert.equal((await bad.stop()).state,'failed');
 assert.equal(await readFile(path,'utf8'),'2147483647\ncorrupt-owner\n');
 // Independent OS probe, not a forced outcome.
 assert.throws(()=>process.kill(2147483647,0),{code:'ESRCH'});
 await writeFile(path,'2147483647\n',{mode:0o600});
 const good=new EvidenceMcpClient(options);
 try{
  const state=await good.start();assert.equal(state.state,'connected',state.lastError);assert.ok(state.pid>1);
  const active=await readFile(path,'utf8');assert.equal(Number(active.split('\n')[0]),state.pid);
  const archives=(await readdir(dir)).filter(n=>n.startsWith('evidence.pid.legacy-archive-'));
  assert.equal(archives.length,1);assert.equal(await readFile(join(dir,archives[0],'original'),'utf8'),'2147483647\n');
 }finally{assert.equal((await good.stop()).state,'stopped');}
 await assert.rejects(readFile(path),{code:'ENOENT'});
});

test('Darwin stop during initial registration read cannot acknowledge an unclassified prior record',async t=>{
 const {dir,path}=await legacyTestFile(t),config=join(dir,'evidence.json');
 const server=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));
 await writeFile(config,JSON.stringify({mcp:{'omjb-evidence':{type:'local',enabled:true,command:[process.execPath,server]}}}),{mode:0o600});
 const original=Object.getOwnPropertyDescriptor(process,'platform');
 if(process.platform!=='darwin')Object.defineProperty(process,'platform',{...original,value:'darwin'});
 t.after(()=>Object.defineProperty(process,'platform',original));
 await writeFile(path,'unknown retained record',{mode:0o600});
 const c=new EvidenceMcpClient({configPath:config,pidFile:path,maxRestarts:0});
 const starting=c.start();const stopping=c.stop();
 await starting;
 const status=await stopping;assert.equal(status.state,'failed');assert.equal(status.connected,false);assert.equal(status.pid,null);
 assert.equal(await readFile(path,'utf8'),'unknown retained record');
 await assert.rejects(stat(path+'.control'),{code:'ENOENT'});
});
