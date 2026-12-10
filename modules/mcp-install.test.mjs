import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {provisionNativeEvidence} from '../scripts/provision-native-evidence.mjs';
async function fixture(fn){
 const root=await mkdtemp(join(tmpdir(),'omh-native-provision-'));
 try{
  const db=join(root,'evidence.db');await writeFile(db,'');
  await fn(root,db);
 }finally{await rm(root,{recursive:true,force:true});}
}
test('native provisioning creates a disabled absolute registration and preserves unrelated settings',()=>fixture(async(root,db)=>{
 const unrelated=join(root,'unrelated.json');await writeFile(unrelated,'{"keep":true}');
 const file=await provisionNativeEvidence(root,db);
 const entry=JSON.parse(await readFile(file,'utf8')).mcp['omjb-evidence'];
 assert.equal(entry.enabled,false);assert.equal(entry.type,'local');assert.equal(entry.timeout,10000);
 assert.equal(entry.command[0],process.execPath);assert.ok(isAbsolute(entry.command[1]));
 assert.match(await readFile(entry.command[1],'utf8'),/openmind-jailbreak-lab-evidence/);
 assert.equal(entry.environment.OMJB_DB_PATH,db);
 assert.equal(await readFile(unrelated,'utf8'),'{"keep":true}');
}));
test('native provisioning refuses missing or non-file databases and relative paths',()=>fixture(async(root,db)=>{
 await assert.rejects(provisionNativeEvidence(root,join(root,'missing')));
 await assert.rejects(provisionNativeEvidence(root,root),/regular file/);
 await assert.rejects(provisionNativeEvidence(root,'relative'),/Absolute/);
}));
test('native provisioning never overwrites an existing registration',()=>fixture(async(root,db)=>{
 const file=await provisionNativeEvidence(root,db);
 const original=await readFile(file,'utf8');
 await assert.rejects(provisionNativeEvidence(root,db),{code:'EEXIST'});
 assert.equal(await readFile(file,'utf8'),original);
}));
test('native provisioning preserves custom registrations and legacy audit history',()=>fixture(async(root,db)=>{
 const profile=join(root,'openmind-harness');await mkdir(profile,{mode:0o700});
 const file=join(profile,'evidence.json');await writeFile(file,'{"custom":true}');
 await assert.rejects(provisionNativeEvidence(root,db),{code:'EEXIST'});
 assert.equal(await readFile(file,'utf8'),'{"custom":true}');
 await mkdir(join(root,'opencode','omh-evidence-audit'),{recursive:true});
 await assert.rejects(provisionNativeEvidence(root,db),/migrate offline/);
 assert.equal(await readFile(file,'utf8'),'{"custom":true}');
}));
