'use strict';
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {lstatSync,readdirSync,readFileSync}=require('node:fs');
const {isAbsolute,join}=require('node:path');

const MAX_FILES=1200;
const MAX_BUNDLE_BYTES=100*1024*1024;
const MAX_OUTPUT=256*1024;
const ENTRY=['python-wasi-job.exe','python-wasi.exe','wasmtime.dll','python.wasm','PYTHON-LICENSE.txt','WASMTIME-LICENSE.txt'];

function enumerate(root){
 if(!isAbsolute(root)||!lstatSync(root).isDirectory())throw Error('invalid WASI bundle');
 const files=[];
 const names=new Set();
 let size=0;
 function visit(current,relative){
  for(const name of readdirSync(current).sort()){
   if(!/^[a-z0-9_.-]+$/i.test(name)||name.endsWith('.')||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name))throw Error('invalid WASI path');
   const path=relative?relative+'/'+name:name, absolute=join(current,name), info=lstatSync(absolute);
   const folded=path.toLowerCase();
   if(names.has(folded)||names.size>=MAX_FILES)throw Error('invalid WASI inventory');
   names.add(folded);
   if(info.isDirectory()){
    if(path!=='lib'&&!path.startsWith('lib/'))throw Error('invalid WASI directory');
    visit(absolute,path);
   }else{
    if(!info.isFile()||info.nlink!==1||(!ENTRY.includes(path)&&!path.startsWith('lib/python3.13/'))||
       !Number.isSafeInteger(info.size)||size+info.size>MAX_BUNDLE_BYTES)throw Error('invalid WASI bundle member');
    size+=info.size;
    const bytes=readFileSync(absolute);
    if(bytes.length!==info.size)throw Error('changed WASI bundle member');
    files.push([path,info.size,createHash('sha256').update(bytes).digest('hex')]);
   }
  }
 }
 visit(root,'');
 for(const entry of [...ENTRY,'lib/python3.13/encodings/__init__.py','lib/python3.13/lib-dynload/omh-wasi-platform-landmark.txt']){
  if(!files.some(([path])=>path===entry))throw Error('incomplete WASI bundle');
 }
 return {version:1,files};
}

function verifyWasiBundle(root,manifestPath){
 const info=lstatSync(manifestPath);
 if(!info.isFile()||info.size<1||info.size>200000)throw Error('invalid WASI manifest');
 const stored=readFileSync(manifestPath,'utf8');
 const expected=JSON.stringify(enumerate(root))+'\n';
 if(stored!==expected)throw Error('WASI runtime verification failed');
}

function windowsPython(root,manifestPath){
 return async(source,{signal}={})=>{
  if(process.platform!=='win32'||signal?.aborted)throw Error('secure WASI runtime unavailable');
  verifyWasiBundle(root,manifestPath);
  if(signal?.aborted)throw Error('Python execution cancelled');
  return new Promise((resolve,reject)=>{
   const child=spawn(join(root,'python-wasi-job.exe'),[join(root,'python.wasm'),join(root,'lib')],{
    cwd:root,env:{SystemRoot:process.env.SystemRoot??process.env.SYSTEMROOT??'C:\\Windows'},
    windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']
   });
   let failure, bytes=0;
   const out=[],err=[];
   function stop(code){
    if(failure)return;
    failure=Object.assign(Error('Python execution stopped'),{code});
    child.kill();
   }
   const timer=setTimeout(()=>stop('PYTHON_TIMEOUT'),15000);
   const abort=()=>stop('PYTHON_CANCELLED');
   signal?.addEventListener('abort',abort,{once:true});
   if(signal?.aborted)abort();
   for(const [stream,chunks] of [[child.stdout,out],[child.stderr,err]])stream.on('data',data=>{
    if(failure)return;
    bytes+=data.length;
    if(bytes>MAX_OUTPUT)stop('PYTHON_LIMIT');
    else chunks.push(data);
   });
   child.stdin.on('error',()=>{});
   child.on('error',()=>stop('PYTHON_START'));
   child.once('close',code=>{
    signal?.removeEventListener('abort',abort);
    clearTimeout(timer);
    if(failure)reject(failure);
    else if(code!==0){
     const message=Buffer.concat(err).toString('utf8');
     const fixedStage=/^Python Windows host job: (pipe duplication|create supervised host|host job membership not verified|expected redirected standard pipes|set host job resource limits|query host exit|supervised host did not report a valid exit)(?: \([0-9]{1,10}\))?(?:\r?\n|$)/m.exec(message)?.[1];
     reject(Object.assign(Error('Python execution failed'),{code:
      code===124?'PYTHON_TIMEOUT':code===4||code===125?'PYTHON_LIMIT':'PYTHON_FAILED',
      childStatus:code,childStage:fixedStage?.replace(/ /g,'-')}));
    }
    else resolve({stdout:Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8')});
   });
   child.stdin.end(source,'utf8');
  });
 };
}

module.exports={enumerate,verifyWasiBundle,windowsPython};
