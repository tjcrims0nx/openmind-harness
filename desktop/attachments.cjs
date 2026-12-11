'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {constants}=require('node:fs');
const {open,lstat}=require('node:fs/promises');
const {basename,extname}=require('node:path');
const {TextDecoder}=require('node:util');

const MAX_FILES=4;
const MAX_BYTES=1024*1024;
const EXTENSIONS=Object.freeze(['txt','md','csv','tsv','json','pdf','docx','xlsx']);
const decoder=new TextDecoder('utf-8',{fatal:true});
const invalidControls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const unsafeName=/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

async function ingest(path){
 const name=basename(path).normalize('NFC');
 const type=extname(name).slice(1).toLowerCase();
 if(!name||name.length>200||unsafeName.test(name)||!EXTENSIONS.includes(type))throw Error('invalid-file');
 const before=await lstat(path,{bigint:true});
 const allowed=info=>info.isFile()&&info.nlink===1n&&info.size>0n&&info.size<=BigInt(MAX_BYTES);
 if(!allowed(before))throw Error('invalid-file');
 const flags=constants.O_RDONLY|(process.platform==='win32'?0:(constants.O_NOFOLLOW|constants.O_NONBLOCK));
 const fd=await open(path,flags);
 try{
  const opened=await fd.stat({bigint:true});
  const unchanged=info=>allowed(info)&&info.ino===before.ino&&info.dev===before.dev&&info.size===before.size&&info.mtimeNs===before.mtimeNs&&info.ctimeNs===before.ctimeNs;
  if(!unchanged(opened))throw Error('invalid-file');
  const bytes=Buffer.alloc(Number(opened.size));
  let offset=0;
  while(offset<bytes.length){
   const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
   if(bytesRead===0)throw Error('invalid-file');
   offset+=bytesRead;
  }
  if(!unchanged(await fd.stat({bigint:true}))||!unchanged(await lstat(path,{bigint:true})))throw Error('invalid-file');
  if(type==='pdf'){
   if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('invalid-file');
  }else if(type==='docx'||type==='xlsx'){
   if(!bytes.subarray(0,4).equals(Buffer.from([0x50,0x4b,3,4])))throw Error('invalid-file');
  }else if(invalidControls.test(decoder.decode(bytes)))throw Error('invalid-file');
  return {id:randomUUID(),name,size:bytes.length,type,bytes,sha256:createHash('sha256').update(bytes).digest('hex')};
 }finally{await fd.close();}
}

// Stores bytes only in the trusted main process. No paths, bytes, or file APIs
// cross the preload boundary. A batch is atomic, and reset revokes imports in progress.
function createAttachmentVault(){
 const entries=new Map();
 let epoch=0, pending=false;
 const list=()=>[...entries.values()].map(({id,name,size,type})=>({id,name,size,type}));
 return {
  list,
  copy(id){
   if(typeof id!=='string')return null;
   const file=entries.get(id);
   return file?{...file,bytes:Buffer.from(file.bytes)}:null;
  },
  has:id=>typeof id==='string'&&entries.has(id),
  remove(id){
   if(typeof id!=='string'||!entries.has(id))return false;
   entries.get(id).bytes.fill(0);
   return entries.delete(id);
  },
  clear(){
   epoch++;
   for(const file of entries.values())file.bytes.fill(0);
   entries.clear();
  },
  async pick(select,authorized){
   if(!authorized())return {status:'denied'};
   if(pending)return {status:'busy'};
   if(entries.size>=MAX_FILES)return {status:'limit',files:list()};
   const started=epoch;
   const current=()=>started===epoch&&authorized();
   pending=true;
   try{
    const paths=await select();
    if(!current())return {status:'denied'};
    if(paths.length===0)return {status:'cancelled',files:list()};
    if(paths.length>MAX_FILES-entries.size)return {status:'limit',files:list()};
    const batch=[];
    for(const path of paths){
     batch.push(await ingest(path));
     if(!current())return {status:'denied'};
    }
    for(const file of batch)entries.set(file.id,file);
    return {status:'added',files:list()};
   }catch{return current()?{status:'invalid',files:list()}:{status:'denied'};}
   finally{pending=false;}
  }
 };
}
module.exports={createAttachmentVault,EXTENSIONS,MAX_FILES,MAX_BYTES};
