import test from 'node:test';
import assert from 'node:assert/strict';
import {BlobReader,BlobWriter,TextReader,TextWriter,ZipReader,ZipWriter} from '@zip.js/zip.js';
import {fileMessage,validFiles} from '../../lib/chat-files.mjs';
import {archivePlan,selectionFits} from '../src/zipChoice.ts';
import limits from '../../lib/chat-file-limits.json' with {type:'json'};

async function zip(entries,check){
 const writer=new ZipWriter(new BlobWriter(),{useWebWorkers:false});
 for(const [name,text] of entries)await writer.add(name,new TextReader(text),{level:0});
 const file=new File([await writer.close()],'fixture.zip');
 const reader=new ZipReader(new BlobReader(file),{useWebWorkers:false,strictness:'strict'});
 try{await check(await reader.getEntries(),file);}finally{await reader.close();}
}
const staged=(name,data)=>{const original=new File([data],name);return {original,name,size:original.size};};

test('seven staged files leave one slot; deselection frees it without changing staged files',async()=>{
 const old=Array.from({length:7},(_,i)=>staged('old'+i+'.txt','old'));
 const before=old.map(f=>f.original);
 await zip([['one/a.txt','a'],['two/a.txt','b']],async(entries,file)=>{
  const plan=archivePlan(entries,file,old,[]);
  assert.equal(plan.remainingSlots,1);
  assert.equal(selectionFits(plan,entries,[],0),true);
  assert.equal(selectionFits(plan,entries,[0],1),false);
  assert.equal(selectionFits(plan,entries,[0],0),true);
  assert.equal(selectionFits(plan,entries,[],1),true);
  assert.equal(await entries[1].getData(new TextWriter(),{checkSignature:true}),'b');
  assert.deepEqual(old.map(f=>f.original),before);
 });
});

test('uses larger of raw/prepared sizes, disables overflowing list or member; exact-byte fits',async()=>{
 const a=staged('draft.txt','a'),b=staged('memo.txt','old');
 // Model the byte accounting of already prepared files without a large archive.
 a.size=limits.bytes-11;b.size=1;
 await zip([['a.txt','abc'],['b.txt','123456'],['c.txt','12345']],async(entries,file)=>{
  const p=archivePlan(entries,file,[a,b],[]);
  assert.equal(p.remainingBytes,8);assert.equal(p.canList,false);
  assert.equal(selectionFits(p,entries,[0],1),false);
  assert.equal(selectionFits(p,entries,[0],2),true);
  assert.equal(selectionFits(p,entries,[0,2],1),false);
 });
});

test('separate same-basename files retain mapping, extension, actual bytes and no parent path',async()=>{
 await zip([['folder/a.txt','one'],['other/a.txt','two'],['third/a (2).txt','three']],async(entries,file)=>{
  const p=archivePlan(entries,file,[staged('A.TXT','old')],[]);
  assert.deepEqual(p.labels,['a (3).txt','a (4).txt','a (2).txt']);
  const submitted=await Promise.all([1,0].map(async i=>[p.labels[i],await entries[i].getData(new TextWriter(),{checkSignature:true})]));
  assert.deepEqual(submitted,[['a (4).txt','two'],['a (3).txt','one']]);
  const attachments=submitted.map(([name,text])=>({name,type:'text/plain',data:Buffer.from(text).toString('base64')}));
  assert.equal(validFiles(attachments,{count:0,size:0}),true);
  const msg={role:'user',content:'',attachments};
  assert.equal(fileMessage(msg,'openai').content,'File: a (4).txt\ntwo\n\nFile: a (3).txt\none');
  for(const protocol of ['anthropic','gemini'])assert.deepEqual(fileMessage(msg,protocol).content.map(p=>p.text),['File: a (4).txt\ntwo','File: a (3).txt\none']);
  assert.ok(p.labels.every(n=>!/[\\/]/.test(n)));
 });
});

test('keeps long safe labels bounded and handles generated suffix collisions',async()=>{
 const stem='😀'.repeat(124)+'abc',base=stem+'.txt';
 assert.equal(base.length,255);
 await zip([['x/'+base,'one'],['y/'+base,'two']],async(entries,file)=>{
  const p=archivePlan(entries,file,[],[]);
  assert.equal(p.labels[0],base);assert.notEqual(p.labels[1],base);
  assert.ok(p.labels[1].endsWith(' (2).txt')&&p.labels[1].length<=255&&p.labels[1].isWellFormed());
 });
});

test('reserves ordinary later picker files and counts earlier items in the same batch',async()=>{
 await zip([['a.txt','zip'],['b.txt','also']],async(entries,file)=>{
  const old=Array.from({length:6},(_,i)=>staged('keep'+i+'.txt','x'));
  const later=new File(['later bytes'],'a.txt');
  const p=archivePlan(entries,file,old,[later]);
  assert.equal(p.remainingSlots,1);
  assert.equal(p.remainingBytes,limits.bytes-6-later.size);
  assert.equal(p.labels[0],'a (2).txt');
  assert.equal(selectionFits(p,entries,[0],1),false);
 });
});

test('explicit attach-list preserves existing manifest behavior; empty and nested members not selectable',async()=>{
 await zip([['folder/notes.md','approved'],['empty.txt',''],['nested.zip','not extracted']],async(entries,file)=>{
  const p=archivePlan(entries,file,[],[]);
  assert.equal(p.canList,true);
  assert.equal(await p.listing.text(),'folder/notes.md (8 bytes)\nempty.txt (0 bytes)\nnested.zip (13 bytes)');
  assert.equal(p.labels[0],'notes.md');
  assert.equal(selectionFits(p,entries,[],1),false);assert.equal(selectionFits(p,entries,[],2),false);
 });
});
