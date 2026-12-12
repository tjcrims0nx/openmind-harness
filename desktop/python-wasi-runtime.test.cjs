'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,mkdirSync,writeFileSync,unlinkSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {enumerate,verifyWasiBundle}=require('./python-wasi-runtime.cjs');

test('sealed WASI inventory detects modification, missing files and extra native payloads',t=>{
 const root=mkdtempSync(join(tmpdir(),'omh-wasi-test-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const runtime=join(root,'runtime'), encodings=join(runtime,'lib','python3.13','encodings');
 mkdirSync(encodings,{recursive:true});
 writeFileSync(join(encodings,'__init__.py'),'stdlib');
 const platformLib=join(runtime,'lib','python3.13','lib-dynload');
 const landmark=join(platformLib,'omh-wasi-platform-landmark.txt');
 mkdirSync(platformLib);
 for(const name of ['python-wasi-job.exe','python-wasi.exe','wasmtime.dll','python.wasm','PYTHON-LICENSE.txt','WASMTIME-LICENSE.txt']){
  writeFileSync(join(runtime,name),'inventory fixture: '+name);
 }
 assert.throws(()=>enumerate(runtime),/incomplete WASI bundle/);
 writeFileSync(landmark,'path landmark');
 const manifest=join(root,'manifest.json');
 writeFileSync(manifest,JSON.stringify(enumerate(runtime))+'\n');
 assert.doesNotThrow(()=>verifyWasiBundle(runtime,manifest));
 writeFileSync(join(encodings,'__init__.py'),'modifi');
 assert.throws(()=>verifyWasiBundle(runtime,manifest),/verification failed/);
 writeFileSync(join(encodings,'__init__.py'),'stdlib');
 writeFileSync(join(runtime,'unverified.dll'),'unknown library');
 assert.throws(()=>verifyWasiBundle(runtime,manifest),/invalid WASI bundle member/);
 unlinkSync(join(runtime,'unverified.dll'));
 unlinkSync(join(runtime,'python-wasi-job.exe'));
 assert.throws(()=>verifyWasiBundle(runtime,manifest),/incomplete WASI bundle/);
});
