/** Declarative plugin studio: review, register and toggle plugin capabilities. */
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {withStateLock} from './state-lock.mjs';
import {quarantineCorruptFile} from './state-recovery.mjs';
const valid=x=>typeof x==='string'&&/^[a-z][a-z0-9.-]{1,63}$/.test(x);
export class PluginRegistry {
 constructor(file){if(!file)throw TypeError('Plugin registry path required');this.file=file;this.plugins=[];}
 async load(){
  try{
   const d=JSON.parse(await readFile(this.file,'utf8'));
   if(!Array.isArray(d.plugins))throw Error('Invalid plugin manifest store');
   this.plugins=d.plugins;
  }catch(e){
   if(e.code==='ENOENT'){this.plugins=[];return this;}
   // A corrupt plugin registry must not crash the process or lose data:
   // quarantine it (rename aside) and start from an empty registry.
   await quarantineCorruptFile(this.file);
   this.plugins=[];
  }
  return this;
 }
 async save(){await mkdir(dirname(this.file),{recursive:true});const tmp=this.file+'.'+randomUUID()+'.tmp';await writeFile(tmp,JSON.stringify({version:1,plugins:this.plugins},null,2),{mode:0o600});await rename(tmp,this.file);}
 async #transaction(change){return withStateLock(this.file,async()=>{await this.load();const result=await change();await this.save();return result;});}
 async register({name,version,description='',capabilities=[],approved=false}={}){
  if(approved!==true)throw Error('Plugin installation requires approval');
  if(!valid(name)||typeof version!=='string'||!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(version)||typeof description!=='string'||description.length>1000||!Array.isArray(capabilities)||capabilities.length>100||!capabilities.every(valid))throw TypeError('Invalid plugin manifest');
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
