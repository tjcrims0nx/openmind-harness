/** Declarative plugin studio: review, register and toggle plugin capabilities. */
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {dirname,basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {withStateLock} from './state-lock.mjs';
import {quarantineCorruptFile,isCorruptStateError,operationalReadError} from './state-recovery.mjs';
const valid=x=>typeof x==='string'&&/^[a-z][a-z0-9._-]{1,63}$/.test(x);
function validManifest({name,version,description,capabilities}){
 return valid(name)&&typeof version==='string'&&/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(version)&&
  typeof description==='string'&&description.length<=1000&&Array.isArray(capabilities)&&
  capabilities.length<=100&&Array.from(capabilities).every(valid);
}
export class PluginRegistry {
 constructor(file){if(!file)throw TypeError('Plugin registry path required');this.file=file;this.plugins=[];this.recovered=false;this.quarantined=null;}
 async #loadLocked(){
  let raw;
  try{raw=await readFile(this.file,'utf8');}
  catch(e){if(e.code==='ENOENT'){this.plugins=[];return this;}throw operationalReadError(this.file,e);}
  let d;
  try{
   d=JSON.parse(raw);
   if(!Array.isArray(d?.plugins))throw Error('Invalid plugin manifest store');
   const names=new Set();
   for(const plugin of d.plugins){
    if(typeof plugin?.enabled!=='boolean'||!validManifest(plugin)||names.has(plugin.name))
     throw Error('Invalid plugin manifest store');
    names.add(plugin.name);
   }
  }
  catch(e){
   if(!isCorruptStateError(e))throw e;
   const dest=await quarantineCorruptFile(this.file,raw);
   if(dest){this.recovered=true;this.quarantined=basename(dest);}
   this.plugins=[];
   return this;
  }
  this.plugins=d.plugins;
  return this;
 }
 async load(){return withStateLock(this.file,async()=>this.#loadLocked());}
 async save(){await mkdir(dirname(this.file),{recursive:true});const tmp=this.file+'.'+randomUUID()+'.tmp';await writeFile(tmp,JSON.stringify({version:1,plugins:this.plugins},null,2),{mode:0o600});await rename(tmp,this.file);}
 async #transaction(change){return withStateLock(this.file,async()=>{await this.#loadLocked();const result=await change();await this.save();return result;});}
 async register({name,version,description='',capabilities=[],approved=false}={}){
  if(approved!==true)throw Error('Plugin installation requires approval');
  if(!validManifest({name,version,description,capabilities}))throw TypeError('Invalid plugin manifest');
  return this.#transaction(async()=>{
   if(this.plugins.some(p=>p.name===name))throw Error('Plugin already registered');
   const plugin={name,version,description,capabilities:[...new Set(capabilities)],enabled:false,registeredAt:new Date().toISOString()};
   this.plugins.push(plugin);return structuredClone(plugin);
  });
 }
 async enable(name,{approved=false}={}){if(approved!==true)throw Error('Plugin enable requires approval');return this.#transaction(async()=>{const p=this.plugins.find(x=>x.name===name);if(!p)throw Error('Plugin unknown');p.enabled=true;return structuredClone(p);});}
 async disable(name){return this.#transaction(async()=>{const p=this.plugins.find(x=>x.name===name);if(!p)throw Error('Plugin unknown');p.enabled=false;return structuredClone(p);});}
 list(){return structuredClone(this.plugins);}
 allowedCapabilities(){return [...new Set(this.plugins.filter(p=>p.enabled).flatMap(p=>p.capabilities))].sort();}
}
