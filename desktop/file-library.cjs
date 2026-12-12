'use strict';
const {randomUUID}=require('node:crypto');
const {constants,openSync,fstatSync,lstatSync,readSync,writeFileSync,fsyncSync,closeSync,renameSync,unlinkSync,mkdirSync}=require('node:fs');
const {dirname}=require('node:path');
const {MAX_INPUT,MAX_TEXT}=require('./document-extractor.cjs');
const MAX_ITEMS=32;
const MAX_CIPHER=6*1024*1024;
const ID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TYPES=new Set(['txt','md','csv','tsv','json','pdf','docx','xlsx']);
function record(value){
 return value&&ID.test(value.id)&&typeof value.name==='string'&&value.name.length>0&&value.name.length<=200&&
  typeof value.sha256==='string'&&/^[a-f0-9]{64}$/.test(value.sha256)&&TYPES.has(value.type)&&
  Number.isSafeInteger(value.size)&&value.size>0&&value.size<=MAX_INPUT&&typeof value.text==='string'&&value.text.length<=MAX_TEXT;
}
const publicRecord=({id,name,type,size})=>({id,name,type,size});

function openFileLibrary(path,codec){
 function read(){
  if(!codec.available())throw Error('secure-storage-unavailable');
  let before;
  try{before=lstatSync(path);}catch(error){if(error.code==='ENOENT')return [];throw error;}
  if(!before.isFile()||before.nlink!==1||before.size>MAX_CIPHER)throw Error('invalid-library');
  const fd=openSync(path,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW|constants.O_NONBLOCK));
  try{
   const info=fstatSync(fd);
   if(!info.isFile()||info.nlink!==1||info.dev!==before.dev||info.ino!==before.ino||info.size!==before.size)throw Error('invalid-library');
   const bytes=Buffer.alloc(info.size);let cursor=0;
   while(cursor<bytes.length){const got=readSync(fd,bytes,cursor,bytes.length-cursor,cursor);if(!got)throw Error('invalid-library');cursor+=got;}
   const decoded=JSON.parse(codec.decrypt(bytes));
   if(decoded?.version!==1||!Array.isArray(decoded.items)||decoded.items.length>MAX_ITEMS||!decoded.items.every(record)||
      new Set(decoded.items.map(x=>x.id)).size!==decoded.items.length)throw Error('invalid-library');
   return decoded.items;
  }finally{closeSync(fd);}
 }
 function write(items){
  if(!codec.available())throw Error('secure-storage-unavailable');
  const encoded=codec.encrypt(JSON.stringify({version:1,items}));
  if(!Buffer.isBuffer(encoded)||encoded.length>MAX_CIPHER)throw Error('library-limit');
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  const temp=path+'.'+randomUUID()+'.tmp';
  let fd;
  try{
   fd=openSync(temp,'wx',0o600);writeFileSync(fd,encoded);fsyncSync(fd);closeSync(fd);fd=undefined;
   renameSync(temp,path);
  }finally{
   if(fd!==undefined)try{closeSync(fd);}catch{}
   try{unlinkSync(temp);}catch{}
  }
 }
 return {
  list:()=>read().map(publicRecord),
  search(query){
   if(typeof query!=='string'||query.length>120||!query.trim())return null;
   const normalize=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
   const term=normalize(query);
   if(!term||term.length>240)return null;
   const titles=[], contents=[];
   for(const item of read()){
    if(normalize(item.name).includes(term))titles.push(publicRecord(item));
    else if(normalize(item.text).includes(term))contents.push(publicRecord(item));
   }
   return titles.concat(contents);
  },
  preview(id){
   if(typeof id!=='string'||!ID.test(id))return null;
   const found=read().find(item=>item.id===id);
   return found?{...publicRecord(found),text:found.text}:null;
  },
  save(item){
   if(!record(item))throw Error('invalid-document');
   const items=read(), found=items.find(previous=>previous.sha256===item.sha256&&previous.type===item.type);
   if(found)return publicRecord(found);
   if(items.length>=MAX_ITEMS)throw Error('library-limit');
   items.unshift(item);
   write(items);
   return publicRecord(item);
  },
  remove(id){
   if(typeof id!=='string'||!ID.test(id))return false;
   const items=read(), kept=items.filter(item=>item.id!==id);
   if(kept.length===items.length)return false;
   write(kept);
   return true;
  }
 };
}
module.exports={openFileLibrary};
