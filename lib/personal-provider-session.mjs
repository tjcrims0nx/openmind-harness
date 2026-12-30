import {customChatURL} from './personal-endpoint.mjs';
// Native renderer IPC only. No HTTP route, operator environment or disk storage.
import {randomUUID} from 'node:crypto';
import {configs} from './provider-config.mjs';
import {hasPersonalCatalog,discoverPersonalModels,catalogFailure,validPersonalModelId} from './provider-models.mjs';
import {checkMessages,makeRequest} from './omh-chat.mjs';
import {limits} from './chat-files.mjs';
import {chatDeltas} from './chat-stream.mjs';

const byId=new Map(configs.filter(c=>c.key&&c.url.startsWith('https://')).map(c=>[c.id,c]));
const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&
 Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const fail=msg=>{throw Error(msg);};
const invalid=()=>fail('Invalid personal provider settings.');
function approvedEndpoints(c){
 const base=c.url.replace(/(?:chat\/completions|messages|models\/)$/,'').replace(/\/$/,'');
 return [...new Set([c.url,base,base+'/'])];
}
function target(id,uri){
 if(id==='custom'){
  const url=customChatURL(uri);
  if(url)return {id,label:'Custom endpoint',key:'personal',url};
  return;
 }
 const c=byId.get(id);
 // A user-entered base or full URI selects *the existing* canonical route, never a fetch URL.
 // Compare literal strings, not normalized origins: no credentials, query, ports, escapes or fragments.
 if(!c||typeof uri!=='string')return;
 return approvedEndpoints(c).includes(uri)?c:undefined;
}
export function personalProviderInfo(){
 return [...byId.values()].map(c=>({id:c.id,label:c.label,endpoint:c.url,approvedEndpoints:approvedEndpoints(c),discovery:hasPersonalCatalog(c.id)}));
}
export function createPersonalSession({confirm,fetcher=globalThis.fetch,emit=()=>{},isCurrent=()=>true}){
 const profiles=new Map(),pending=new Map();let alive=true;
 function requireAlive(){if(!alive||!isCurrent())fail('Personal provider session has ended.');}
 function profile(q){
  requireAlive();const p=profiles.get(q?.provider);
  if(!p||typeof q?.handle!=='string'||p.handle!==q.handle)fail('Re-enter your personal provider settings.');
  return p;
 }
 function erase(p){if(p){p.controller?.abort();p.key='';profiles.delete(p.c.id);}}
 function expire(){alive=false;pending.clear();for(const p of [...profiles.values()])erase(p);}
 async function configure(q){
  requireAlive();
  if(!exact(q,['provider','endpoint','key'])||typeof q.key!=='string'||!q.key||q.key.length>4096||/[^!-~]/.test(q.key))invalid();
  const c=target(q.provider,q.endpoint);if(!c)fail('Use an approved HTTPS endpoint for this provider.');
  const stamp=Symbol();pending.set(c.id,stamp);
  try{
   if(await confirm({provider:c.id,label:c.label,endpoint:c.url})!==true)fail('Personal connection not approved.');
   requireAlive();if(pending.get(c.id)!==stamp)fail('Personal settings changed.');
   erase(profiles.get(c.id));const p={c,handle:randomUUID(),key:q.key,controller:null};profiles.set(c.id,p);
   return {handle:p.handle};
  }finally{if(pending.get(c.id)===stamp)pending.delete(c.id);}
 }
 function forget(q){
  if(!exact(q,['provider','handle']))invalid();const p=profile(q);pending.delete(p.c.id);erase(p);return true;
 }
 function stop(q){
  if(!exact(q,['provider','handle']))invalid();const p=profile(q);
  if(!p.controller)return false;p.controller.abort();return true;
 }
 async function perform(p,work,ms){
  if(p.controller)fail('This provider already has a request in progress.');
  const ctl=new AbortController();p.controller=ctl;
  const signal=AbortSignal.any([ctl.signal,AbortSignal.timeout(ms)]);
  try{return await work(signal);}finally{ctl.abort();if(p.controller===ctl)p.controller=null;}
 }
 async function discover(q){
  if(!exact(q,['provider','handle']))invalid();const p=profile(q);
  if(!hasPersonalCatalog(p.c.id))fail('Discovery is unavailable. Enter a model ID.');
  return perform(p,async signal=>{
   let listing;try{listing=await discoverPersonalModels(p.c,p.key,fetcher,signal);}
   catch(e){if(signal.aborted)fail('Discovery stopped or timed out.');fail(catalogFailure(e).error);}
   requireAlive();if(signal.aborted||profiles.get(p.c.id)!==p)fail('Personal settings changed.');return listing;
  },7000);
 }
 async function send(q){
  if(!exact(q,['provider','handle','model','messages']))invalid();const p=profile(q),c=p.c;
  if(!validPersonalModelId(c,q.model))fail('Enter a valid model ID for this provider.');
  const messages=checkMessages(q.messages);
  if(!messages||Buffer.byteLength(JSON.stringify({provider:c.id,model:q.model,messages}))>(messages.some(m=>m.attachments)?limits.requestBytes:22000))fail('Invalid chat messages.');
  if(messages.some(m=>m.attachments?.some(f=>f.type==='application/pdf'))&&!['openai','anthropic','gemini'].includes(c.id))fail('Choose a provider that accepts PDF files.');
  const request=makeRequest(c,p.key,q.model,messages,undefined,true,'Reply in Markdown.');
  return perform(p,async signal=>{
   let answer;
   try{answer=await fetcher(request.url,{method:'POST',headers:{'Content-Type':'application/json',...request.headers},body:JSON.stringify(request.body),
     signal,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});}
   catch{fail(signal.aborted?'Reply stopped or timed out.':'Could not reach the selected provider.');}
   if(!answer.ok){
    await answer.body?.cancel().catch(()=>{});
    if(answer.status===503)fail('Provider temporarily unavailable (HTTP 503). Retry this model later. No automatic retry or model switch.');
    if(answer.status===429)fail('Provider rate limit or quota reached (HTTP 429). Check quota before retrying this model.');
    fail('Provider request failed (HTTP '+answer.status+').');
   }
   let text='';try{
    for await(const delta of chatDeltas(answer.body,c.id)){
     requireAlive();signal.throwIfAborted();if(profiles.get(c.id)!==p||text.length+delta.length>20000)throw Error();
     text+=delta;emit({handle:p.handle,text});
    }
   }catch{fail(signal.aborted?'Reply stopped or timed out.':'Provider reply was interrupted.');}
   requireAlive();if(signal.aborted||!text.trim()||profiles.get(c.id)!==p)fail('Provider reply was incomplete.');
   return {text,model:q.model};
  },c.id==='gemini'?75000:25000);
 }
 return Object.freeze({configure,discover,send,stop,forget,expire});
}
