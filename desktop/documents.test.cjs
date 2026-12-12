'use strict';
const test=require('node:test');
const {once}=require('node:events');
const {Worker}=require('node:worker_threads');
const assert=require('node:assert/strict');
const {crc32}=require('node:zlib');
const {createCipheriv,createDecipheriv,randomBytes,randomUUID}=require('node:crypto');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {mkdtemp,rm,readFile,writeFile}=require('node:fs/promises');
const {extractInWorker}=require('./document-worker.cjs');
const {openFileLibrary}=require('./file-library.cjs');

function zip(parts){
 const local=[],central=[];
 let offset=0;
 for(const [filename,data] of Object.entries(parts)){
  const name=Buffer.from(filename), bytes=Buffer.from(data), crc=crc32(bytes);
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);
  h.writeUInt32LE(crc,14);h.writeUInt32LE(bytes.length,18);h.writeUInt32LE(bytes.length,22);h.writeUInt16LE(name.length,26);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);
  c.writeUInt32LE(crc,16);c.writeUInt32LE(bytes.length,20);c.writeUInt32LE(bytes.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
  local.push(h,name,bytes);central.push(c,name);offset+=h.length+name.length+bytes.length;
 }
 const directory=Buffer.concat(central), end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(local.length/3,8);end.writeUInt16LE(local.length/3,10);
 end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,directory,end]);
}
function pdf(){
 const stream='BT /F1 12 Tf 10 30 Td (Real PDF text) Tj ET';
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 60] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
  '<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
 ];
 let text='%PDF-1.4\n';const offsets=[];
 for(const [i,value] of objects.entries()){offsets.push(text.length);text+=(i+1)+' 0 obj\n'+value+'\nendobj\n';}
 const xref=text.length;
 text+='xref\n0 6\n0000000000 65535 f \n'+offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+
  'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(text);
}
const wordNS='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const sheetNS='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
test('PDF worker initializes the parser before receiving any document bytes', {timeout:30_000}, async t=>{
 const worker=new Worker(join(__dirname,'document-worker.cjs'),{workerData:{type:'pdf'},stdout:true,stderr:true});
 worker.stdout.resume();worker.stderr.resume();
 t.after(()=>worker.terminate());
 assert.deepEqual(await once(worker,'message'),[{kind:'ready'}]);
 worker.postMessage(new Uint8Array(pdf()));
 const [result]=await once(worker,'message');
 assert.equal(result.kind,'result');
 assert.match(result.text,/Real PDF text/);
});

test('worker extracts text from a real PDF and parses quoted CSV cells',async()=>{
 assert.match(await extractInWorker('pdf',pdf()),/Real PDF text/);
 assert.equal(await extractInWorker('csv',Buffer.from('Name,Value\r\n"Example, Inc",42\r\n')),'"Name"\t"Value"\n"Example, Inc"\t"42"');
});
test('worker extracts paragraphs, shared strings, and cached XLSX values without running formulas',async()=>{
 const word=zip({'word/document.xml':`<w:document xmlns:w="${wordNS}"><w:body><w:p><w:r><w:t>First line</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body></w:document>`});
 assert.equal(await extractInWorker('docx',word),'First line\nSecond line');
 const sheet=zip({
  'xl/workbook.xml':`<workbook xmlns="${sheetNS}"/>`,
  'xl/sharedStrings.xml':`<sst xmlns="${sheetNS}"><si><t>Revenue</t></si></sst>`,
  'xl/worksheets/sheet1.xml':`<worksheet xmlns="${sheetNS}"><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>SUM(40,2)</f><v>42</v></c></row></sheetData></worksheet>`
 });
 assert.equal(await extractInWorker('xlsx',sheet),'[sheet1]\nA1: Revenue\tB1: 42');
});
test('worker rejects invalid PDF, XML document types, macros, and expanded archives over limit',async()=>{
 await assert.rejects(extractInWorker('pdf',Buffer.from('not a PDF')),/document-unreadable/);
 await assert.rejects(extractInWorker('docx',zip({'word/document.xml':`<!DOCTYPE w:document [<!ENTITY local SYSTEM "file:///tmp/should-not-be-read">]><w:document xmlns:w="${wordNS}">&local;</w:document>`})),/document-unreadable/);
 await assert.rejects(extractInWorker('docx',zip({'word/document.xml':'<document/>','word/vbaProject.bin':'binary'})),/document-unreadable/);
 await assert.rejects(extractInWorker('docx',zip(Object.fromEntries(Array.from({length:513},(_,i)=>['ignore/'+i,'x'])))),/document-unreadable/);
});
test('library storage persists encrypted records, fails closed, and removes saved text',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'omh-library-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const pathname=join(dir,'file-library.v1');
 const key=randomBytes(32);let available=true;
 // Real authenticated encryption runs on this filesystem in unit tests.
 // Electron safeStorage integration is verified separately in the desktop suite.
 const codec={
  available:()=>available,
  encrypt(text){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([cipher.update(text),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]);},
  decrypt(bytes){const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString();}
 };
 const id=randomUUID(), item={id,name:'private.txt',size:9,type:'txt',sha256:'e'.repeat(64),text:'private contents'};
 const first=openFileLibrary(pathname,codec);
 assert.deepEqual(first.list(),[]);
 assert.equal(first.save(item).id,id);
 const original=await readFile(pathname);
 assert.equal(original.includes(Buffer.from(item.text)),false);
 assert.equal(original.includes(Buffer.from(item.name)),false);
 const reopened=openFileLibrary(pathname,codec);
 assert.equal(reopened.preview(id).text,item.text);
 assert.deepEqual(reopened.search('  PRIVATE   CONTENTS  '),[{id,name:item.name,size:item.size,type:item.type}]);
 assert.deepEqual(reopened.search('ＰＲＩＶＡＴＥ.TXT'),[{id,name:item.name,size:item.size,type:item.type}]);
 assert.deepEqual(reopened.search('nothing matches'),[]);
 for(const bad of [null,{},'   ','x'.repeat(121)])assert.equal(reopened.search(bad),null);
 assert.deepEqual(await readFile(pathname),original);
 assert.equal(reopened.save({...item,id:randomUUID()}).id,id);
 assert.equal(reopened.list().length,1);
 available=false;
 assert.throws(()=>reopened.remove(id),/secure-storage-unavailable/);
 assert.deepEqual(await readFile(pathname),original);
 available=true;
 await writeFile(pathname,Buffer.from('corrupt'));
 assert.throws(()=>reopened.save(item));
 assert.equal((await readFile(pathname)).toString(),'corrupt');
 await writeFile(pathname,original);
 assert.equal(reopened.remove(id),true);
 assert.deepEqual(reopened.search('private'),[]);
 assert.deepEqual(openFileLibrary(pathname,codec).list(),[]);
});
