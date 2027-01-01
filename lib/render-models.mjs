import {customEndpoint,validBearer,validCustomModel} from './custom-provider.mjs';

// These routes are static and same-origin with the server's existing named chat
// transports. Do not send a visitor's key to a second provider or follow links.
const ROUTES=Object.freeze({
 together:'https://api.together.xyz/v1/models',
 zai:'https://api.z.ai/api/paas/v4/models',
 qwen:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models',
 openai:'https://api.openai.com/v1/models',
 anthropic:'https://api.anthropic.com/v1/models?limit=100',
 gemini:'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
 deepseek:'https://api.deepseek.com/models',
 groq:'https://api.groq.com/openai/v1/models',
 openrouter:'https://openrouter.ai/api/v1/models/user',
 moonshot:'https://api.moonshot.ai/v1/models'
});
export function modelReceipt(reported,requested){
 return validCustomModel(reported)?reported:'Requested '+requested;
}
export const canList=id=>Object.hasOwn(ROUTES,id);
export function validNamedModel(id,model){
 return typeof model==='string'&&model.length<=96&&validCustomModel(model)&&
  (id!=='gemini'||/^gemini-[a-zA-Z0-9._-]+$/.test(model));
}
export function policyFor(config,env={}){
 // A discovery response never grants permission to spend a shared credential
 // or to widen the operator's existing visitor policy.
 const raw=env['OMH_PUBLIC_'+config.id.toUpperCase()+'_MODELS'];
 const extra=raw===undefined||raw===''?[]:String(raw).split(',').map(s=>s.trim());
 if(extra.length>64||extra.some(id=>!validNamedModel(config.id,id)))
  throw Error('Invalid public provider model configuration.');
 return Array.from(new Set([config.fallback,...extra]));
}
const MAX=1024*1024;
export class CatalogError extends Error{
 constructor(status){
  super(({401:'The provider rejected this key.',403:'This key cannot list models.',404:'The endpoint does not provide a model list.',405:'The endpoint does not provide a model list.',429:'Model discovery is rate-limited.',503:'The model catalog is temporarily unavailable.'})[status]??'Model discovery failed.');
  this.status=[401,403,404,405,429,503].includes(status)?status:502;
 }
}
async function boundedJSON(response){
 if(!response.ok||!response.body){await response.body?.cancel();throw new CatalogError(response.status);}
 const size=Number(response.headers.get('content-length')||0);
 if(size>MAX){await response.body.cancel();throw Error('Model list too large.');}
 const reader=response.body.getReader(),chunks=[];let n=0;
 try{
  while(true){const {value,done}=await reader.read();if(done)break;
   n+=value.byteLength;if(n>MAX){await reader.cancel();throw Error('Model list too large.');}chunks.push(value);}
 }finally{reader.releaseLock();}
 const joined=new Uint8Array(n);let i=0;for(const c of chunks){joined.set(c,i);i+=c.length;}
 return JSON.parse(new TextDecoder().decode(joined));
}
async function listed(url,provider,key,signal,fetcher){
 if(!validBearer(key))throw Error('Enter your provider key.');
 const headers=provider==='gemini'?{'x-goog-api-key':key}:provider==='anthropic'?
  {'x-api-key':key,'anthropic-version':'2023-06-01'}:{Authorization:'Bearer '+key};
 const timer=new AbortController(),stop=()=>timer.abort(),expiry=setTimeout(stop,7000);
 if(signal?.aborted)stop();signal?.addEventListener('abort',stop,{once:true});
 try{
  const response=await fetcher(url,{method:'GET',headers:{...headers,Accept:'application/json'},credentials:'omit',
   cache:'no-store',referrerPolicy:'no-referrer',redirect:'error',signal:timer.signal});
  const data=await boundedJSON(response);
  // Scan one bounded page. Never follow an upstream-supplied URL.
  const rows=provider==='gemini'?data.models:provider==='together'&&Array.isArray(data)?data:data.data;
  if(!Array.isArray(rows)||rows.length>5000)throw Error();
  const ids=rows.flatMap(row=>{
   if(provider==='gemini'){
    if(typeof row?.name!=='string'||!row.name.startsWith('models/')||!Array.isArray(row.supportedGenerationMethods)||!row.supportedGenerationMethods.includes('generateContent'))return [];
    return [row.name.slice(7)];
   }
   return [row?.id];
  }).filter(id=>provider==='custom'?validCustomModel(id):validNamedModel(provider,id));
  const unique=[...new Set(ids.filter(id=>!id.includes(key)))];
  return {models:unique.slice(0,512),partial:unique.length>512||Boolean(data.nextPageToken||data.has_more)};
 }catch(error){throw error instanceof CatalogError?error:new CatalogError(502);}
 finally{clearTimeout(expiry);signal?.removeEventListener('abort',stop);}
}
export async function listNamedModels(config,key,allowed,signal,fetcher=fetch){
 if(!config||!canList(config.id)||new URL(ROUTES[config.id]).origin!==new URL(config.url).origin)
  throw Error('Model discovery is not supported for this provider.');
 const {models,partial}=await listed(ROUTES[config.id],config.id,key,signal,fetcher);
 return {models:models.filter(id=>allowed.includes(id)),partial};
}
export async function listCustomModels(endpoint,origins,key,signal,fetcher=fetch){
 const checked=customEndpoint(endpoint,origins);
 if(checked!==endpoint)throw Error('Confirm a canonical approved chat endpoint first.');
 // Only this explicit browser action queries the OpenAI-compatible models
 // resource. Keep the selected origin + API prefix exactly; no Render relay.
 return listed(checked.slice(0,-'/chat/completions'.length)+'/models','custom',key,signal,fetcher);
}
