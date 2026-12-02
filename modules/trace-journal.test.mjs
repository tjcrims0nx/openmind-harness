import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {TraceJournal} from './trace-journal.mjs';

const dir=async fn=>{const d=await mkdtemp(join(tmpdir(),'omh-audit-'));try{return await fn(d);}finally{await rm(d,{recursive:true,force:true});}};
const seed=async(d,n=3)=>{const j=new TraceJournal(join(d,'audit.jsonl'),{enabled:true});for(let i=0;i<n;i++)await j.record('task.queued',{id:'t'+i,kind:'echo'});return j;};
const lines=async d=>(await readFile(join(d,'audit.jsonl'),'utf8')).trim().split('\n');
const rewriteLines=async(d,fn)=>{const ls=await lines(d);await writeFile(join(d,'audit.jsonl'),fn(ls).join('\n')+'\n');};

// --- Gap 1: no tamper-evidence. A cleanly re-written valid-JSON line is
// invisible to the current code (read() parses it, auditIntegrity() is quiet).
test('audit integrity: altering a recorded field is detected',()=>dir(async d=>{
 await seed(d,3);
 await rewriteLines(d,ls=>{const e=JSON.parse(ls[1]);e.fields.id='forged';ls[1]=JSON.stringify(e);return ls;});
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.equal(v.ok,false);
 assert.equal(v.total,3);
 assert.ok(v.issues.some(i=>i.line===2&&i.reason==='hash-mismatch'),JSON.stringify(v.issues));
}));
test('audit integrity: altering a recorded timestamp is detected',()=>dir(async d=>{
 await seed(d,2);
 await rewriteLines(d,ls=>{const e=JSON.parse(ls[0]);e.at='2000-01-01T00:00:00.000Z';ls[0]=JSON.stringify(e);return ls;});
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.equal(v.ok,false);
 assert.ok(v.issues.some(i=>i.line===1&&i.reason==='hash-mismatch'),JSON.stringify(v.issues));
}));

// --- Gap 2: no completeness verification. Deleting or reordering entries
// leaves no trace in the current code.
test('audit integrity: deleting a middle entry breaks completeness',()=>dir(async d=>{
 await seed(d,3);
 await rewriteLines(d,ls=>ls.filter((_,i)=>i!==1));
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.equal(v.ok,false);
 assert.equal(v.total,2);
 assert.ok(v.issues.some(i=>i.reason==='sequence-gap'),JSON.stringify(v.issues));
}));
test('audit integrity: reordering entries is detected',()=>dir(async d=>{
 await seed(d,3);
 await rewriteLines(d,ls=>[ls[1],ls[0],ls[2]]);
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.equal(v.ok,false);
 assert.ok(v.issues.some(i=>i.reason==='sequence-gap'||i.reason==='prev-mismatch'),JSON.stringify(v.issues));
}));
test('audit integrity: duplicating an entry is detected',()=>dir(async d=>{
 await seed(d,2);
 await rewriteLines(d,ls=>[ls[0],ls[1],ls[1]]);
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.equal(v.ok,false);
 assert.ok(v.issues.some(i=>i.reason==='sequence-gap'),JSON.stringify(v.issues));
}));

// --- The chain itself: contiguous sequence numbers, prev linkage, hash.
test('audit integrity: recorded entries are hash-chained with contiguous sequence numbers',()=>dir(async d=>{
 const file=join(d,'audit.jsonl');
 // A fresh instance per record, as the CLI/daemon do on every invocation:
 // the chain must resume from the file, not restart.
 for(let i=0;i<3;i++)await new TraceJournal(file,{enabled:true}).record('task.queued',{id:'t'+i,kind:'echo'});
 const entries=await new TraceJournal(file).read();
 assert.deepEqual(entries.map(e=>e.seq),[1,2,3]);
 assert.equal(entries[0].prev,'GENESIS');
 assert.equal(entries[1].prev,entries[0].hash);
 assert.equal(entries[2].prev,entries[1].hash);
 for(const e of entries)assert.match(e.hash,/^[0-9a-f]{64}$/);
}));
test('audit integrity: a clean journal verifies ok',()=>dir(async d=>{
 await seed(d,3);
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.deepEqual(v,{ok:true,total:3,chained:3,legacy:0,firstSeq:1,lastSeq:3,issues:[]});
}));
test('audit integrity: a missing journal reports as missing, not as a verified empty journal',()=>dir(async d=>{
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.deepEqual(v,{ok:false,missing:true,total:0,chained:0,legacy:0,firstSeq:null,lastSeq:null,issues:[{line:null,seq:null,reason:'missing-journal'}]});
}));

// --- Legacy entries (written before chaining) must be reported as
// unverifiable, never silently trusted as tamper-evident.
test('audit integrity: legacy entries without chain fields are reported, not trusted',()=>dir(async d=>{
 const file=join(d,'audit.jsonl');
 await writeFile(file,JSON.stringify({at:new Date().toISOString(),type:'task.queued',fields:{id:'old'}})+'\n');
 const v=await new TraceJournal(file).verify();
 assert.equal(v.ok,false);
 assert.equal(v.legacy,1);
 assert.ok(v.issues.some(i=>i.line===1&&i.reason==='legacy-entry'),JSON.stringify(v.issues));
}));
test('audit integrity: a chained entry anchors to the legacy tail it follows',()=>dir(async d=>{
 const file=join(d,'audit.jsonl');
 await writeFile(file,JSON.stringify({at:new Date().toISOString(),type:'task.queued',fields:{id:'old'}})+'\n');
 await new TraceJournal(file,{enabled:true}).record('task.queued',{id:'t1',kind:'echo'});
 const v=await new TraceJournal(file).verify();
 // The legacy line is still reported unverifiable, but the chained entry
 // after it verifies: deleting or altering the legacy tail breaks the anchor.
 assert.equal(v.legacy,1);
 assert.equal(v.chained,1);
 assert.ok(!v.issues.some(i=>i.reason==='hash-mismatch'||i.reason==='prev-mismatch'||i.reason==='sequence-gap'),JSON.stringify(v.issues));
 await rewriteLines(d,ls=>{const e=JSON.parse(ls[0]);e.fields.id='forged';ls[0]=JSON.stringify(e);return ls;});
 const v2=await new TraceJournal(file).verify();
 assert.ok(v2.issues.some(i=>i.reason==='prev-mismatch'),JSON.stringify(v2.issues));
}));

// --- auditIntegrity() must surface the chain result after read().
test('audit integrity: auditIntegrity reports the chain result after read',()=>dir(async d=>{
 await seed(d,2);
 const j=new TraceJournal(join(d,'audit.jsonl'));
 await j.read();
 assert.equal(j.auditIntegrity().chain.ok,true);
 assert.equal(j.auditIntegrity().chain.chained,2);
 await rewriteLines(d,ls=>{const e=JSON.parse(ls[0]);e.fields.id='forged';ls[0]=JSON.stringify(e);return ls;});
 const j2=new TraceJournal(join(d,'audit.jsonl'));
 await j2.read();
 assert.equal(j2.auditIntegrity().chain.ok,false);
 assert.ok(j2.auditIntegrity().chain.issues.some(i=>i.reason==='hash-mismatch'));
}));

// --- Fail-closed append: a journal whose tail cannot be parsed has no
// trustworthy chain head, so recording must refuse rather than bury it.
test('audit integrity: appending refuses to extend a journal with a corrupt tail',()=>dir(async d=>{
 await seed(d,2);
 await writeFile(join(d,'audit.jsonl'),(await readFile(join(d,'audit.jsonl'),'utf8'))+'{corrupt\n');
 const j=new TraceJournal(join(d,'audit.jsonl'),{enabled:true});
 await assert.rejects(j.record('task.queued',{id:'t2',kind:'echo'}),/corrupt/i);
}));

// --- Existing behaviour, guarded: corrupt lines stay preserved and reported.
test('audit integrity: corrupt lines are still preserved and reported',()=>dir(async d=>{
 await seed(d,2);
 await writeFile(join(d,'audit.jsonl'),(await readFile(join(d,'audit.jsonl'),'utf8'))+'{corrupt\n');
 const j=new TraceJournal(join(d,'audit.jsonl'));
 const entries=await j.read();
 assert.equal(entries.length,2);
 assert.equal(j.auditIntegrity().degraded,true);
 assert.equal(j.auditIntegrity().skipped,1);
 assert.equal(j.auditIntegrity().total,3);
 assert.deepEqual(j.auditIntegrity().skippedLines,['{corrupt']);
}));

// --- Existing behaviour, guarded: redaction and validation are unchanged.
test('audit integrity: secrets in chained entries are still redacted',()=>dir(async d=>{
 const file=join(d,'audit.jsonl');
 await new TraceJournal(file,{enabled:true}).record('task.queued',{id:'t0',apiKey:'sk-1234567890abcdef'});
 const entries=await new TraceJournal(file).read();
 assert.equal(entries[0].fields.apiKey,'[REDACTED]');
 assert.equal(entries[0].seq,1);
}));
test('audit integrity: unknown event types are still rejected',()=>dir(async d=>{
 const j=new TraceJournal(join(d,'audit.jsonl'),{enabled:true});
 await assert.rejects(j.record('secret.leak',{}),TypeError);
}));
test('audit integrity: a disabled journal records nothing and verifies empty',()=>dir(async d=>{
 const file=join(d,'audit.jsonl');
 const j=new TraceJournal(file);
 assert.equal(await j.record('task.queued',{id:'t0'}),false);
 assert.deepEqual(await new TraceJournal(file).verify(),{ok:false,missing:true,total:0,chained:0,legacy:0,firstSeq:null,lastSeq:null,issues:[{line:null,seq:null,reason:'missing-journal'}]});
}));

// --- Blocker 1 fix: concurrent writers are serialized under one
// cross-process lock, so two writers starting together cannot fork the
// chain with duplicate sequence numbers.
test('audit integrity: two concurrent writers produce one chain with consecutive sequence numbers',()=>dir(async d=>{
 const file=join(d,'audit.jsonl');
 const writers=[0,1].map(()=>new TraceJournal(file,{enabled:true}));
 await Promise.all(writers.map((j,w)=>Promise.all(Array.from({length:5},(_,i)=>j.record('task.queued',{id:'w'+w+'-t'+i,kind:'echo'})))));
 const entries=await new TraceJournal(file).read();
 assert.equal(entries.length,10);
 assert.deepEqual(entries.map(e=>e.seq),[1,2,3,4,5,6,7,8,9,10]);
 assert.equal(new Set(entries.map(e=>e.fields.id)).size,10);
 for(let i=1;i<entries.length;i++)assert.equal(entries[i].prev,entries[i-1].hash);
 const v=await new TraceJournal(file).verify();
 assert.equal(v.ok,true);
 assert.equal(v.total,10);
}));

// --- Blocker 2 limit: deleting the tail leaves a valid prefix that still
// verifies. This is the documented limitation: detecting a deleted tail
// would require an independently trusted checkpoint holding the expected
// sequence number and hash.
test('audit integrity: deleting the tail leaves a valid prefix that still verifies',()=>dir(async d=>{
 await seed(d,3);
 await rewriteLines(d,ls=>ls.slice(0,2));
 const v=await new TraceJournal(join(d,'audit.jsonl')).verify();
 assert.equal(v.ok,true);
 assert.equal(v.total,2);
 assert.equal(v.lastSeq,2);
}));

// A valid final record missing its terminating newline must not be
// corrupted by the next append: the writer terminates the tail first,
// so both records stay on separate lines and the chain still verifies.
test('audit integrity: appending after a record missing its trailing newline preserves both records',()=>dir(async d=>{
 await seed(d,2);
 const file=join(d,'audit.jsonl');
 const raw=await readFile(file,'utf8');
 await writeFile(file,raw.replace(/\n$/,''));
 await new TraceJournal(file,{enabled:true}).record('task.queued',{id:'t2',kind:'echo'});
 const entries=await new TraceJournal(file).read();
 assert.equal(entries.length,3);
 assert.deepEqual(entries.map(e=>e.seq),[1,2,3]);
 const v=await new TraceJournal(file).verify();
 assert.equal(v.ok,true);
 assert.equal(v.total,3);
}));
