import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {sourcePath,checkText,importSnapshot,reviewEdit,applyReviewed,undoReviewed,changedRegion,verifySnapshot,snippetDraft,codingLimits} from '../src/localCoding.ts';
const empty=()=>new Map();
const selected=(path,text,name=path.split('/').at(-1))=>({path,file:new File([text],name)});
const read=async(path='src/main.ts',text='one\ntwo\n')=>importSnapshot(empty(),[selected(path,text)]);
test('virtual paths accept only bounded safe relative source names',()=>{
 for(const p of ['../main.ts','src/../main.ts','C:/main.ts','/main.ts','src\\main.ts','src//main.ts','.env','src/.git/config.txt','credentials.json','id_rsa.txt','node_modules/main.js','CON.txt','main.ts ','a.zip','host.exe'])assert.throws(()=>sourcePath(p),p);
 for(const p of ['src/main.ts','app/My File.kt','Makefile','docs/README.md','scripts/build.sh'])assert.equal(sourcePath(p),p);
});
test('source copy round-trips UTF-8 and BOM exactly',async()=>{
 const item=selected('src/hello.ts','\uFEFF// café 😀\n'),snapshot=await importSnapshot(empty(),[item]),value=snapshot.get(item.path);
 assert.equal(value.text,'\uFEFF// café 😀\n');assert.equal(value.sha256,createHash('sha256').update(value.text).digest('hex'));assert.equal(value.bytes,item.file.size);
 assert.deepEqual(new Uint8Array(await item.file.arrayBuffer()),new TextEncoder().encode(value.text));
});
test('invalid UTF-8, binary and Unicode boundaries fail closed',async()=>{
 await assert.rejects(importSnapshot(empty(),[selected('bad.ts',new Uint8Array([0xc0,0xaf]))]),/UTF-8/);
 await assert.rejects(importSnapshot(empty(),[selected('bad.ts','\0bad')]),/UTF-8/);
 assert.throws(()=>checkText('\ud800'),/Unicode/);assert.throws(()=>checkText('\udc00'),/Unicode/);assert.throws(()=>checkText('é'.repeat(32769)),/64 KiB/);
});
test('deny secret name relabelling, duplicates, directory collision, and bounds before read',async()=>{
 let reads=0;const bad=selected('seemingly.txt','private','.env');bad.file.arrayBuffer=async()=>{reads++;throw Error('should not read')};
 await assert.rejects(importSnapshot(empty(),[bad]),/path/);assert.equal(reads,0);
 const good=selected('src/main.ts','ok');good.file.arrayBuffer=async()=>{reads++;throw Error('should not read')};
 await assert.rejects(importSnapshot(empty(),[good,selected('SRC/MAIN.ts','other')]),/Duplicate/);
 await assert.rejects(importSnapshot(empty(),[good,selected('src/main.ts/nested.ts','other')]),/directory/);
 await assert.rejects(importSnapshot(empty(),Array.from({length:49},(_,i)=>selected('f'+i+'.ts','x'))),/1–48/);
 await assert.rejects(importSnapshot(empty(),Array.from({length:17},(_,i)=>selected('f'+i+'.ts','x'.repeat(codingLimits.fileBytes)))),/1 MiB/);
 assert.equal(reads,0);
});
test('cancelled import leaves previous snapshot intact without further reads',async()=>{
 const base=await read(),ctrl=new AbortController();let reads=0;
 const a=selected('first.ts','a');a.file.arrayBuffer=async()=>{ctrl.abort();return new TextEncoder().encode('a').buffer};
 const b=selected('second.ts','b');b.file.arrayBuffer=async()=>{reads++;return new TextEncoder().encode('b').buffer};
 await assert.rejects(importSnapshot(base,[a,b],ctrl.signal),{name:'AbortError'});assert.equal(reads,0);assert.equal(base.size,1);
});
test('review apply undo fresh hashes and reject stale/tampered revisions',async()=>{
 const base=await read(),path='src/main.ts',r=await reviewEdit(base,path,'one\nreplacement\n');
 assert.deepEqual(changedRegion(r.before.text,r.after.text),{prefix:1,suffix:1,removed:['two'],added:['replacement']});
 const result=await applyReviewed(base,r);assert.equal(result.snapshot.get(path).text,r.after.text);
 assert.equal((await undoReviewed(result.snapshot,result.undo)).get(path).sha256,base.get(path).sha256);
 await assert.rejects(applyReviewed(result.snapshot,r),/changed/);
 await assert.rejects(applyReviewed(base,{...r,after:{...r.after,text:'tamper'}}),/changed/);
 const other=await applyReviewed(result.snapshot,await reviewEdit(result.snapshot,path,'third'));
 await assert.rejects(undoReviewed(other.snapshot,result.undo),/changed/);
 assert.equal(base.get(path).text,'one\ntwo\n');
});
test('verify integrity, JSON syntax, merge markers and whitespace without execution',async()=>{
 const snapshot=await importSnapshot(empty(),[selected('settings.json','{invalid'),selected('src/main.ts','<<<<<<< HEAD\nlet x=1;  \n')]);
 const check=await verifySnapshot(snapshot);assert.equal(check.files,2);assert.equal(check.warnings.length,3);
 const corrupt=new Map(snapshot);corrupt.set('settings.json',{...snapshot.get('settings.json'),sha256:'0'.repeat(64)});
 await assert.rejects(verifySnapshot(corrupt),/integrity/);
});
test('only explicitly selected bounded source is staged as text',()=>{
 const text='never-shared\nselected content\nother-hidden';const start=text.indexOf('selected'),end=start+'selected content'.length;
 const draft=snippetDraft('src/main.ts',text,start,end);assert.ok(draft.endsWith('selected content'));assert.ok(!draft.includes('never-shared'));assert.ok(!draft.includes('other-hidden'));
 assert.throws(()=>snippetDraft('src/main.ts',text,0,0),/Select/);assert.throws(()=>snippetDraft('src/main.ts','a'.repeat(6001),0,6001),/6000/);assert.throws(()=>snippetDraft('src/main.ts','😀',0,1),/Unicode/);
});
