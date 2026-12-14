'use strict';
const {resolve}=require('node:path');
const {writeFileSync}=require('node:fs');
const {enumerate}=require('./python-wasi-runtime.cjs');
const base=resolve(__dirname,'python-wasi-runtime');
const manifest=resolve(__dirname,'python-wasi-manifest.json');
writeFileSync(manifest,JSON.stringify(enumerate(base))+'\n',{flag:'wx'});
