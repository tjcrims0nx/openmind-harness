'use strict';
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {extractDocument,warmPdfParser,MAX_INPUT,MAX_TEXT}=require('./document-extractor.cjs');

const EXTRACTION_MS=10_000;
const PDF_STARTUP_MS=25_000;
if(!isMainThread){
 const type=workerData.type;
 const ready=type==='pdf'?warmPdfParser():Promise.resolve();
 void ready.then(()=>{
  parentPort.once('message',data=>{
   if(!(data instanceof Uint8Array)||!data.length||data.length>MAX_INPUT){
    parentPort.postMessage({kind:'error',code:'invalid-input'});return;
   }
   const bytes=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
   void extractDocument(type,bytes).then(
    text=>parentPort.postMessage({kind:'result',text}),
    ()=>parentPort.postMessage({kind:'error',code:'extraction-error'})
   ).finally(()=>bytes.fill(0));
  });
  parentPort.postMessage({kind:'ready'});
 },()=>parentPort.postMessage({kind:'error',code:'parser-init-error'}));
}
function extractInWorker(type,bytes){
 if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_INPUT||
    (type==='pdf'&&bytes.subarray(0,5).toString()!=='%PDF-')){
  return Promise.reject(Object.assign(Error('document-unreadable'),{code:'invalid-input'}));
 }
 // No file data is sent until the worker (and the PDF parser, if applicable)
 // is ready. A slower cold start cannot extend the 10s file-processing limit.
 return new Promise((resolve,reject)=>{
  const worker=new Worker(__filename,{
   workerData:{type},env:{},execArgv:[],stdout:true,stderr:true,
   resourceLimits:{maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:24,stackSizeMb:4}
  });
  worker.stdout.resume();worker.stderr.resume();
  let finished=false, ready=false;
  function stop(code,text){
   if(finished)return;
   finished=true;clearTimeout(timer);void worker.terminate().catch(()=>{});
   if(typeof text==='string'&&text.length<=MAX_TEXT)resolve(text);
   else reject(Object.assign(Error('document-unreadable'),{code}));
  }
  let timer=setTimeout(()=>stop('parser-startup-timeout'),type==='pdf'?PDF_STARTUP_MS:EXTRACTION_MS);
  worker.on('message',result=>{
   if(finished)return;
   if(result?.kind==='ready'&&!ready){
    ready=true;
    if(type==='pdf'){
     clearTimeout(timer);
     timer=setTimeout(()=>stop('extraction-timeout'),EXTRACTION_MS);
    }
    const data=new Uint8Array(bytes);
    try{worker.postMessage(data,[data.buffer]);}catch{stop('worker-transfer-error');}
   }else if(ready&&result?.kind==='result')stop('invalid-result',result.text);
   else if(result?.kind==='error'&&['invalid-input','extraction-error','parser-init-error'].includes(result.code))stop(result.code);
   else stop('worker-protocol-error');
  });
  worker.once('error',()=>stop(ready?'worker-extraction-error':'worker-startup-error'));
  worker.once('exit',()=>stop(ready?'worker-extraction-exit':'worker-startup-exit'));
 });
}
module.exports={extractInWorker};
