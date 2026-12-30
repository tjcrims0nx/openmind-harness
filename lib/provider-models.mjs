/** Discovery is explicit, local-dashboard-only. The catalog narrows, never expands, operator approval. */
import {configs,listChatProviders,safeModel,validModelId} from './provider-config.mjs';
const endpoints=Object.freeze({
 together:'https://api.together.xyz/v1/models', zai:'https://api.z.ai/api/paas/v4/models',
 qwen:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models',
 openai:'https://api.openai.com/v1/models', anthropic:'https://api.anthropic.com/v1/models',
 gemini:'https://generativelanguage.googleapis.com/v1beta/models',
 deepseek:'https://api.deepseek.com/models', groq:'https://api.groq.com/openai/v1/models',
 openrouter:'https://openrouter.ai/api/v1/models/user', moonshot:'https://api.moonshot.ai/v1/models'
});
export function approvedModels(env,c){
 const model=safeModel(env,c);if(!model)return [];
 const raw=env[c.modelKey+'_ALLOWLIST'];
 if(typeof raw!=='string'||!raw.length||raw.length>4096)return [model];
 const ids=raw.split(',');if(ids.length>32||!ids.every(validModelId))return [model];
 return [...new Set([model,...ids])];
}
export function desktopProviders(env){
 return listChatProviders(env).map((p,i)=>({...p,models:approvedModels(env,configs[i]),discovery:Boolean(endpoints[p.id])}));
}
const catalogErrors=Object.freeze({
 credential:'The provider did not accept its configured credential.',
 permission:'The credential does not have permission to list models.',
 missing:'This endpoint did not provide a model catalog.',
 busy:'The provider is busy or rate-limited. Retry discovery later.',
 timeout:'Model discovery timed out.',offline:'Could not reach the provider catalog.',
 invalid:'The provider returned an unreadable or oversized model list.'
});
class CatalogError extends Error{constructor(code){super(catalogErrors[code]);this.code=code;}}
export function catalogFailure(err){
 return {error:(err instanceof CatalogError?catalogErrors[err.code]:catalogErrors.invalid)+' Your selection has not changed.'};
}
async function readCatalog(response,budget,signal){
 signal.throwIfAborted();
 if(!response.ok){
  await response.body?.cancel();
  throw new CatalogError(({401:'credential',403:'permission',404:'missing',405:'missing',429:'busy',503:'busy'})[response.status]||'offline');
 }
 if(!response.body||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){
  await response.body?.cancel();throw Error('Catalog unavailable');
 }
 const reader=response.body.getReader(),parts=[];
 try{
  for(;;){signal.throwIfAborted();const {done,value}=await reader.read();signal.throwIfAborted();if(done)break;
   budget.bytes+=value.byteLength;if(budget.bytes>524288){await reader.cancel();throw Error('Catalog too large');}parts.push(value);
  }
 }finally{reader.releaseLock();}
 return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
export const validPersonalModelId=(c,id)=>validModelId(id)&&(c.id!=='gemini'||/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id));
export const hasPersonalCatalog=id=>id==='custom'||Object.hasOwn(endpoints,id);
export function discoverApprovedModels(env,c,fetcher=fetch,clientSignal){
 return discover(env,c,fetcher,clientSignal,approvedModels(env,c));
}
// Callable only with a separately supplied owner credential in the native process.
// No request-level option turns an operator-owned model list into an unfiltered one.
export function discoverPersonalModels(c,key,fetcher,signal){
 return discover({[c.key]:key},c,fetcher,signal,null);
}
async function discover(env,c,fetcher,clientSignal,allow){
 const address=!allow&&c.id==='custom'?c.url.slice(0,-'/chat/completions'.length)+'/models':
  Object.hasOwn(endpoints,c.id)?endpoints[c.id]:undefined;
 if(!address||!env[c.key])throw Error('Discovery unavailable');
 const dest=new URL(address);if(dest.origin!==new URL(c.url).origin)throw Error('Unexpected catalog origin');
 const found=new Set(),seen=new Set(),budget={bytes:0};
 const headers={Accept:'application/json'};
 if(c.id==='gemini')headers['x-goog-api-key']=env[c.key];
 else if(c.id==='anthropic'){headers['x-api-key']=env[c.key];headers['anthropic-version']='2023-06-01';}
 else headers.Authorization='Bearer '+env[c.key];
 const timeout=AbortSignal.timeout(6000);
 const signal=clientSignal?AbortSignal.any([clientSignal,timeout]):timeout;
 for(let page=1;page<=4;page++){
  signal.throwIfAborted();
  let response;try{response=await fetcher(dest.href,{method:'GET',headers,redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal});}
  catch{throw new CatalogError(signal.aborted?'timeout':'offline');}
  let doc;try{doc=await readCatalog(response,budget,signal);}
  catch(err){if(signal.aborted)throw new CatalogError('timeout');throw err;}
  const rows=c.id==='gemini'?doc.models:Array.isArray(doc)?doc:doc.data;
  if(!Array.isArray(rows)||rows.length>4096)throw Error('Invalid model catalog');
  for(const row of rows){let id;
   if(row?.active===false||row?.lifecycle==='retired'||(c.id==='together'&&row?.type&&row.type!=='chat'))continue;
   if(c.id==='gemini'){if(typeof row?.name!=='string'||!row.name.startsWith('models/')||!Array.isArray(row.supportedGenerationMethods)||!row.supportedGenerationMethods.includes('generateContent'))continue;id=row.name.slice(7);}
   else id=row?.id;
   if((allow?validModelId(id)&&allow.includes(id):validPersonalModelId(c,id))){
    if(id.includes(env[c.key]))continue;
    if(!allow&&found.size>=128&&!found.has(id))return {models:[...found],partial:true};
    found.add(id);
   }
  }
  let next=c.id==='gemini'?doc.nextPageToken:c.id==='anthropic'&&doc.has_more?doc.last_id:undefined;
  if(next){
   if(typeof next!=='string'||next.length>512||next.includes(env[c.key])||seen.has(next))return {models:[...found],partial:true};
   seen.add(next);dest.searchParams.set(c.id==='gemini'?'pageToken':'after_id',next);
  }
  if(!next || (allow&&found.size===allow.length))return {models:[...found],partial:false};
 }
 return {models:[...found],partial:true};
}
