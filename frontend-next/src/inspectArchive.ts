import {BlobReader,ZipReader,type Entry,type FileEntry} from '@zip.js/zip.js';
import {limits} from './chatFiles';

export async function inspectArchive(file:File){
 if(!file.size||file.size>limits.archiveBytes)throw Error('Choose a ZIP up to 32 MiB.');
 const reader=new ZipReader(new BlobReader(file),{useWebWorkers:false,strictness:'strict'});
 const entries:Entry[]=[];
 let expanded=0;
 try{
  for await(const entry of reader.getEntriesGenerator()){
   if(entries.length>=limits.archiveEntries||entry.filename.length>512)throw Error('Archive exceeds the 512-entry or path length limit.');
   expanded+=entry.uncompressedSize;
   if(!Number.isSafeInteger(expanded)||expanded>limits.archiveBytes)throw Error('Expanded archive exceeds 32 MiB.');
   entries.push(entry);
  }
  return {entries,close:()=>reader.close()};
 }catch(error){await reader.close();throw error;}
}

export async function entryBlob(entry:FileEntry,max:number){
 if(entry.encrypted)throw Error('Unlock the archive before attaching its files.');
 if(entry.uncompressedSize>max)throw Error('This archive entry is too large.');
 const chunks:ArrayBuffer[]=[];
 let size=0;
 await entry.getData(new WritableStream<Uint8Array>({write(chunk){
  size+=chunk.byteLength;
  if(size>max||size>entry.uncompressedSize)throw Error('Archive entry exceeds its declared size.');
  chunks.push(new Uint8Array(chunk).buffer);
 }}),{checkSignature:true,useWebWorkers:false});
 if(size!==entry.uncompressedSize)throw Error('Incomplete archive entry.');
 return new Blob(chunks);
}
const elements=(root:Element|Document,name:string)=>Array.from(root.getElementsByTagNameNS('*',name));
const textRuns=(el:Element)=>elements(el,'t').map(t=>t.textContent??'').join('');

export async function officeText(file:File){
 const archive=await inspectArchive(file);
 try{
  const xml=async(entry:FileEntry)=>{
   const raw=await (await entryBlob(entry,4*1024*1024)).text();
   if(/<!DOCTYPE/i.test(raw))throw Error('Unsupported document XML.');
   const doc=new DOMParser().parseFromString(raw,'application/xml');
   if(elements(doc,'parsererror').length)throw Error('Invalid document XML.');
   return doc;
  };
  const files=archive.entries.filter((e):e is FileEntry=>!e.directory);
  const word=/\.docx$/i.test(file.name),sheet=/\.xlsx$/i.test(file.name);
  const pattern=word?/^word\/document\.xml$/:sheet?/^xl\/worksheets\/sheet\d+\.xml$/:/^ppt\/slides\/slide\d+\.xml$/;
  const parts=files.filter(e=>pattern.test(e.filename)).sort((a,b)=>a.filename.localeCompare(b.filename,'en',{numeric:true}));
  if(!parts.length)throw Error('Could not find readable document content.');
  const shared=sheet&&files.find(e=>e.filename==='xl/sharedStrings.xml');
  const strings=shared?elements(await xml(shared),'si').map(textRuns):[];
  const lines:string[]=[];
  let length=0;
  function append(line:string){
   length+=line.length+1;
   if(length>limits.textBytes)throw Error('The extracted document exceeds 256 KiB.');
   lines.push(line);
  }
  for(const part of parts){
   const doc=await xml(part);
   if(!word)append(part.filename);
   if(sheet){
    for(const row of elements(doc,'row')){
     append(elements(row,'c').map(c=>{
      const v=elements(c,'v')[0]?.textContent??'';
      const value=c.getAttribute('t')==='s'?strings[Number(v)]??'':c.getAttribute('t')==='inlineStr'?textRuns(c):v;
      return (c.getAttribute('r')??'')+'='+value;
     }).join('\t'));
    }
   }else for(const p of elements(doc,'p'))append(textRuns(p));
  }
  return lines.join('\n');
 }finally{await archive.close();}
}
