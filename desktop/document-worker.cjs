'use strict';
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {extractDocument,MAX_TEXT}=require('./document-extractor.cjs');

if(!isMainThread){
 const bytes=Buffer.from(workerData.bytes);
 void extractDocument(workerData.type,bytes).then(text=>parentPort.postMessage({text}),()=>parentPort.postMessage(null))
  .finally(()=>bytes.fill(0));
}
function extractInWorker(type,bytes){
 // A parser cannot block the Electron main thread. Bound both its heap and
 // wall time. No paths, provider credentials, or workspace objects are passed.
 return new Promise((resolve,reject)=>{
  const worker=new Worker(__filename,{
   workerData:{type,bytes:new Uint8Array(bytes)},env:{},execArgv:[],stdout:true,stderr:true,
   resourceLimits:{maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:24,stackSizeMb:4}
  });
  worker.stdout.resume();worker.stderr.resume();
  let finished=false;
  function stop(text){
   if(finished)return;
   finished=true;clearTimeout(timer);void worker.terminate().catch(()=>{});
   if(typeof text==='string'&&text.length<=MAX_TEXT)resolve(text);
   else reject(Error('document-unreadable'));
  }
  const timer=setTimeout(()=>stop(),10_000);
  worker.once('message',result=>stop(result?.text));
  worker.once('error',()=>stop());
  worker.once('exit',()=>stop());
 });
}
module.exports={extractInWorker};
