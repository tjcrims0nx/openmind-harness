'use strict';

const MAX_INPUT = 1024 * 1024;
const MAX_TEXT = 160_000;
const MAX_XML = 2 * 1024 * 1024;
const MAX_ZIP_TOTAL = 12 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 512;
const OFFICE = /^(?:word\/document\.xml|xl\/workbook\.xml|xl\/sharedStrings\.xml|xl\/worksheets\/sheet[1-9]\d*\.xml)$/;
const decoder = new TextDecoder('utf-8', {fatal:true});

function bounded(value) {
 if(typeof value!=='string'||value.length>MAX_TEXT)throw Error('document-limit');
 return value;
}

async function readOffice(bytes) {
 const yauzl=require('yauzl');
 const zip=await new Promise((resolve,reject)=>yauzl.fromBuffer(bytes,{lazyEntries:true,validateEntrySizes:true,strictFileNames:true},(error,file)=>error?reject(error):resolve(file)));
 try{
  const parts=new Map(), seen=new Set();
  let expanded=0;
  if(zip.entryCount>MAX_ZIP_ENTRIES)throw Error('archive-limit');
  await new Promise((resolve,reject)=>{
   zip.on('error',reject);
   zip.on('end',resolve);
   zip.on('entry',entry=>{
    const name=entry.fileName;
    expanded+=entry.uncompressedSize;
    if(seen.has(name)||expanded>MAX_ZIP_TOTAL||/(?:vbaProject\.bin|^xl\/externalLinks\/)/i.test(name))return reject(Error('unsupported-archive'));
    seen.add(name);
    if(!OFFICE.test(name))return zip.readEntry();
    if(entry.uncompressedSize>MAX_XML||(entry.generalPurposeBitFlag&1))return reject(Error('archive-limit'));
    zip.openReadStream(entry,(error,stream)=>{
     if(error)return reject(error);
     const chunks=[];
     let size=0;
     stream.on('data',chunk=>{
      size+=chunk.length;
      if(size>MAX_XML)stream.destroy(Error('archive-limit'));
      else chunks.push(chunk);
     });
     stream.on('error',reject);
     stream.on('end',()=>{
      if(size!==entry.uncompressedSize)return reject(Error('archive-size'));
      try{parts.set(name,decoder.decode(Buffer.concat(chunks,size)));zip.readEntry();}catch(error){reject(error);}
     });
    });
   });
   zip.readEntry();
  });
  return parts;
 }finally{zip.close();}
}

function xml(source,open,text,close){
 const {SaxesParser}=require('saxes');
 const parser=new SaxesParser({xmlns:true});
 let depth=0;
 parser.on('doctype',()=>{throw Error('unsupported-xml');});
 parser.on('opentag',tag=>{if(++depth>48)throw Error('xml-depth');open(tag);});
 parser.on('text',text);
 parser.on('cdata',text);
 parser.on('closetag',tag=>{close(tag);depth--;});
 parser.write(source).close();
}
function docx(parts){
 const doc=parts.get('word/document.xml');if(!doc)throw Error('missing-document');
 const word='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
 let result='', inText=false;
 xml(doc,tag=>{
  if(tag.uri!==word)return;
  if(tag.local==='t')inText=true;
  else if(tag.local==='tab')result=bounded(result+'\t');
  else if(tag.local==='br')result=bounded(result+'\n');
 },text=>{if(inText)result=bounded(result+text);},tag=>{
  if(tag.uri!==word)return;
  if(tag.local==='t')inText=false;
  else if(tag.local==='p')result=bounded(result+'\n');
 });
 return result.trim();
}
function xlsx(parts){
 const workbook=parts.get('xl/workbook.xml');
 const worksheets=[...parts].filter(([name])=>name.startsWith('xl/worksheets/')).sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}));
 if(!workbook||!worksheets.length||worksheets.length>32)throw Error('unsupported-workbook');
 const ss='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
 const shared=[];
 let accumulator='', sharedLength=0, inString=false;
 if(parts.has('xl/sharedStrings.xml'))xml(parts.get('xl/sharedStrings.xml'),tag=>{
  if(tag.uri===ss&&tag.local==='si')accumulator='';
  if(tag.uri===ss&&tag.local==='t')inString=true;
 },text=>{if(inString){sharedLength+=text.length;if(sharedLength>MAX_TEXT)throw Error('document-limit');accumulator+=text;}},tag=>{
  if(tag.uri===ss&&tag.local==='t')inString=false;
  if(tag.uri===ss&&tag.local==='si'){if(shared.length>=20000)throw Error('document-limit');shared.push(accumulator);}
 });
 let output='', cellCount=0;
 for(const [name,source] of worksheets){
  output=bounded(output+'['+name.slice('xl/worksheets/'.length,-4)+']\n');
  let cell=null,row=[], reading=false;
  xml(source,tag=>{
   if(tag.uri!==ss)return;
   if(tag.local==='c'){
    if(++cellCount>20000)throw Error('document-limit');
    cell={ref:tag.attributes.r?.value??'',type:tag.attributes.t?.value??'',value:''};
   }else if(cell&&(tag.local==='v'||(tag.local==='t'&&cell.type==='inlineStr')))reading=true;
  },text=>{if(cell&&reading)cell.value=bounded(cell.value+text);},tag=>{
   if(tag.uri!==ss)return;
   if(tag.local==='v'||tag.local==='t')reading=false;
   if(tag.local==='c'&&cell){
    let value=cell.value;
    if(cell.type==='s'){
     if(!/^\d+$/.test(value)||Number(value)>=shared.length)throw Error('invalid-shared-string');
     value=shared[Number(value)];
    }
    // No formulas, hyperlinks, or external content are executed.
    row.push((/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(cell.ref)?cell.ref+': ':'')+value);
    cell=null;
   }
   if(tag.local==='row'){output=bounded(output+row.join('\t')+'\n');row=[];}
  });
  output=bounded(output+'\n');
 }
 return output.trim();
}

let pdfParser;
async function warmPdfParser(){
 // Load both PDF.js entrypoints before the untrusted file is sent. The
 // Node parser imports the worker module lazily on getDocument otherwise.
 pdfParser??=import('pdfjs-dist/legacy/build/pdf.mjs').then(async parser=>{
  await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  return parser;
 });
 return pdfParser;
}
async function pdf(bytes){
 if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('invalid-pdf');
 const {getDocument}=await warmPdfParser();
 const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,disableRange:true,disableStream:true,enableXfa:false,stopAtErrors:true,maxImageSize:1});
 try{
  const doc=await task.promise;
  if(doc.numPages>100)throw Error('document-limit');
  let output='';
  for(let index=1;index<=doc.numPages;index++){
   const page=await doc.getPage(index);
   const content=await page.getTextContent();
   for(const item of content.items)if(typeof item.str==='string')output=bounded(output+item.str+(item.hasEOL?'\n':' '));
   output=bounded(output+'\n');page.cleanup();
  }
  return output.trim();
 }finally{await task.destroy();}
}
async function extractDocument(type,bytes){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_INPUT)throw Error('document-limit');
 if(type==='pdf')return pdf(bytes);
 if(type==='docx'||type==='xlsx'){
  if(!bytes.subarray(0,4).equals(Buffer.from([0x50,0x4b,3,4])))throw Error('invalid-archive');
  const parts=await readOffice(bytes);
  return type==='docx'?docx(parts):xlsx(parts);
 }
 if(type==='csv'){
  const {parse}=require('csv-parse/sync');
  let result='', rows=0;
  const decoded=decoder.decode(bytes);
  parse(decoded,{bom:true,max_record_size:16_384,on_record(record){
   if(++rows>10_000||record.length>512)throw Error('document-limit');
   result=bounded(result+record.map(value=>JSON.stringify(value)).join('\t')+'\n');
   return null;
  }});
  return result.trim();
 }
 if(!['txt','md','tsv','json'].includes(type))throw Error('unsupported-document');
 return bounded(decoder.decode(bytes));
}

module.exports={extractDocument,warmPdfParser,MAX_INPUT,MAX_TEXT};
