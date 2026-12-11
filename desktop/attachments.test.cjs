'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,writeFile,rm,link,symlink}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createAttachmentVault,MAX_BYTES,MAX_FILES}=require('./attachments.cjs');

async function files(t){
 const dir=await mkdtemp(join(tmpdir(),'omh-file-import-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return {dir,async file(name,bytes='text é\n'){const path=join(dir,name);await writeFile(path,bytes);return path;}};
}
const yes=()=>true;

test('imports real UTF-8 files, returns only safe metadata, and removes exact IDs',async t=>{
 const {file}=await files(t);
 const notes=await file('Notes.MD'), data=await file('data.csv','value\n42\n');
 const vault=createAttachmentVault();
 const result=await vault.pick(async()=>[notes,data],yes);
 assert.equal(result.status,'added');
 assert.deepEqual(result.files.map(({name,size,type})=>({name,size,type})),[
  {name:'Notes.MD',size:8,type:'md'},{name:'data.csv',size:9,type:'csv'}
 ]);
 for(const metadata of result.files)assert.deepEqual(Object.keys(metadata).sort(),['id','name','size','type']);
 assert.equal(vault.remove('missing'),false);
 assert.equal(vault.remove(result.files[0].id),true);
 assert.deepEqual(vault.list(),result.files.slice(1));
 vault.clear();
 assert.deepEqual(vault.list(),[]);
});

test('denied selection never opens the picker, and revocation blocks pending import',async t=>{
 const {file}=await files(t), path=await file('note.txt');
 const vault=createAttachmentVault();
 let calls=0, authorized=false, finish;
 const select=async()=>{calls++;return [path];};
 assert.deepEqual(await vault.pick(select,()=>authorized),{status:'denied'});
 assert.equal(calls,0);
 authorized=true;
 const pending=vault.pick(()=>new Promise(resolve=>{finish=resolve;}),()=>authorized);
 assert.deepEqual(await vault.pick(select,yes),{status:'busy'});
 authorized=false;
 finish([path]);
 assert.deepEqual(await pending,{status:'denied'});
 assert.deepEqual(vault.list(),[]);
});

test('reset aborts an in-flight selection even if its document is still authorized',async t=>{
 const {file}=await files(t), path=await file('note.txt');
 const vault=createAttachmentVault();
 let finish;
 const pending=vault.pick(()=>new Promise(resolve=>{finish=resolve;}),yes);
 vault.clear();
 finish([path]);
 assert.deepEqual(await pending,{status:'denied'});
 assert.deepEqual(await vault.pick(async()=>[],yes),{status:'cancelled',files:[]});
});

test('rejects oversized, empty, disguised binary, invalid UTF-8 and misleading names atomically',async t=>{
 const {dir,file}=await files(t), valid=await file('valid.txt');
 const invalid=await Promise.all([
  file('huge.txt',Buffer.alloc(MAX_BYTES+1,65)),
  file('empty.txt',''), file('binary.txt',Buffer.from([77,90,0,0])),
  file('broken.txt',Buffer.from([0xc3,0x28])),
  file('report\u202etxt.md'), file('script.html')
 ]);
 const vault=createAttachmentVault();
 for(const path of [...invalid,dir]){
  const result=await vault.pick(async()=>[valid,path],yes);
  assert.deepEqual(result,{status:'invalid',files:[]});
 }
});

test('rejects hard-linked files and directory links',async t=>{
 const {dir,file}=await files(t), target=await file('target.txt');
 const linked=join(dir,'linked.txt');
 const directoryLink=join(dir,'directory-link.txt');
 await link(target,linked);
 await symlink(dir,directoryLink,'junction');
 const vault=createAttachmentVault();
 for(const path of [linked,target,directoryLink])assert.equal((await vault.pick(async()=>[path],yes)).status,'invalid');
 assert.deepEqual(vault.list(),[]);
});

test('enforces capacity without cropping a selection or reading extra files',async t=>{
 const {file}=await files(t);
 const paths=await Promise.all(Array.from({length:MAX_FILES+1},(_,i)=>file(i+'.txt')));
 const vault=createAttachmentVault();
 assert.deepEqual(await vault.pick(async()=>paths,yes),{status:'limit',files:[]});
 const result=await vault.pick(async()=>paths.slice(0,MAX_FILES),yes);
 assert.equal(result.files.length,MAX_FILES);
 let opened=false;
 const overflow=await vault.pick(async()=>{opened=true;return paths;},yes);
 assert.equal(overflow.status,'limit');
 assert.equal(opened,false);
 assert.deepEqual(vault.list(),result.files);
});
