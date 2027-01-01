/** Standalone, single-operator OpenUI chat. Never starts the desktop runtime. */
import {createServer} from 'node:http';
import {readFile, readdir} from 'node:fs/promises';
import {join, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canList,policyFor,listNamedModels,CatalogError} from '../lib/render-models.mjs';
import {configs} from '../lib/provider-config.mjs';
import {parseCustomOrigins,ANTHROPIC_PROVIDER,ANTHROPIC_MODELS,validAnthropicModel} from '../lib/custom-provider.mjs';
import {checkMessages, handleChat, listChatProviders, verifyWebAccess} from '../lib/omh-chat.mjs';

const dist = fileURLToPath(new URL('../frontend-next/dist/', import.meta.url));
import {limits} from '../lib/chat-files.mjs';

const MAX_TEXT_BODY = 24000;
const types = new Map([
 ['.html','text/html; charset=utf-8'], ['.js','text/javascript; charset=utf-8'],
 ['.css','text/css; charset=utf-8'], ['.webp','image/webp'],
 ['.woff2','font/woff2'], ['.woff','font/woff'], ['.ttf','font/ttf'],
 ['.svg','image/svg+xml'], ['.png','image/png'],
]);

function boundedInteger(raw, fallback, max){
 if(raw===undefined)return fallback;
 if(!/^[1-9]\d*$/.test(raw)||Number(raw)>max)throw Error('Invalid demo limit or port.');
 return Number(raw);
}

function publicOrigin(env){
 const configured = env.RENDER_EXTERNAL_URL || env.OMH_DEMO_ORIGIN;
 if(!configured)throw Error('Set OMH_DEMO_ORIGIN for local testing or run as a Render Web Service.');
 const url=new URL(configured);
 const local=url.protocol==='http:' && url.hostname==='127.0.0.1';
 if((url.protocol!=='https:'&&!local)||url.username||url.password||
    url.pathname!=='/'||url.search||url.hash)throw Error('Invalid demo origin.');
 return url.origin;
}

function hasSameOriginReferer(req,origin){
 // Some browsers omit Origin for same-origin fetches. Neither an absent
 // Origin nor Sec-Fetch-Site alone is enough to accept a write.
 if(req.headers['sec-fetch-site']!=='same-origin')return false;
 try{return new URL(req.headers.referer).origin===origin;}catch{return false;}
}

function reply(res,status,value){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
 res.end(JSON.stringify(value));
}

function adaptResponse(res){
 let status=200;
 const api={
  setHeader:(key,value)=>res.setHeader(key,value),
  status(code){status=code;return api;},
  json(value){reply(res,status,value);},
 };
 return api;
}

async function readBody(req,maxBody){
 const length=req.headers['content-length'];
 if(length && Number(length)>maxBody){req.resume();throw Object.assign(Error(),{status:413});}
 const parts=[];
 let total=0;
 // Stop buffering at the limit, and let Node discard remaining bytes.
 for await(const part of req.iterator({destroyOnReturn:false})){
  total+=part.length;
  if(total<=maxBody)parts.push(part);
  else { req.resume(); throw Object.assign(Error(),{status:413}); }
 }
 return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

async function loadAssets(root){
 const index=await readFile(join(root,'index.html'));
 const icon=await readFile(join(root,'app-icon.webp'));
 const assets=new Map([['/',{type:types.get('.html'),bytes:index}],['/app-icon.webp',{type:types.get('.webp'),bytes:icon}]]);
 const license=await readFile(join(root,'OpenUI-LICENSE.txt'));
 assets.set('/OpenUI-LICENSE.txt',{type:'text/plain; charset=utf-8',bytes:license});
 for(const entry of await readdir(join(root,'assets'),{withFileTypes:true})){
  if(!entry.isFile()||!/^[-\w.]+$/.test(entry.name)||!types.has(extname(entry.name)))continue;
  const path='/assets/'+entry.name;
  assets.set(path,{type:types.get(extname(entry.name)),bytes:await readFile(join(root,'assets',entry.name))});
 }
 if(![...assets.keys()].some(path=>path.endsWith('.js')))throw Error('No built OpenUI JavaScript found.');
 return assets;
}

export async function createDemoServer({env=process.env,root=dist,fetcher=fetch,now=Date.now}={}){
 const origin=publicOrigin(env);
 const byok=env.OMH_PUBLIC_BYOK==='1';
 // These two existing providers document browser-compatible SDK clients.
 // Extra exact origins require administrator approval, not visitor-supplied egress.
 const browserProviders=configs.filter(c=>['openai','groq'].includes(c.id)).map(c=>new URL(c.url).origin);
 const customOrigins=byok?[...new Set([...browserProviders,...parseCustomOrigins(env.OMH_PUBLIC_CUSTOM_ORIGINS)])]:[];
 const supported=configs.filter(config=>config.key&&config.url.startsWith('https://'));
 const namedPolicy=new Map(byok?supported.map(c=>[c.id,policyFor(c,env)]):[]);
 const publicGemini=byok&&env.OMH_PUBLIC_GEMINI==='1';
 const publicModel=env.OMH_CHAT_GEMINI_MODEL??'gemini-3.5-flash-lite';
 if(publicGemini&&(!env.GEMINI_API_KEY?.trim()||!/^gemini-[A-Za-z0-9._-]{1,80}$/.test(publicModel))){
  throw Error('Public Gemini requires a server-side key and valid Gemini model.');
 }
 const publicGeminiCap=publicGemini?boundedInteger(env.OMH_PUBLIC_GEMINI_DAILY_LIMIT,10,50):0;
 const publicGeminiEnv=publicGemini?Object.freeze({
  GEMINI_API_KEY:env.GEMINI_API_KEY,OMH_CHAT_GEMINI_MODEL:publicModel,
 }):null;
 const token=env.OMH_WEB_ACCESS_TOKEN;
 if(!byok&&!/^[A-Za-z0-9_-]{43,128}$/.test(token??''))throw Error('Set a random OMH_WEB_ACCESS_TOKEN (at least 43 URL-safe characters).');
 if(!byok&&(!env.GEMINI_API_KEY?.trim()||!/^gemini-[A-Za-z0-9._-]{1,80}$/.test(env.OMH_CHAT_GEMINI_MODEL??''))){
  throw Error('Set GEMINI_API_KEY and OMH_CHAT_GEMINI_MODEL explicitly.');
 }
 const chatEnv=Object.freeze({
  OMH_WEB_ACCESS_TOKEN:token, GEMINI_API_KEY:env.GEMINI_API_KEY,
  OMH_CHAT_GEMINI_MODEL:env.OMH_CHAT_GEMINI_MODEL,
 });
 const providers=byok
  ?[
   ...(publicGemini?[{id:'hosted-gemini',label:'Gemini (shared demo)',model:publicModel,available:true}]:[]),
   ...listChatProviders({}).filter(provider=>supported.some(config=>config.id===provider.id)),
  ]
  :listChatProviders(chatEnv).filter(provider=>provider.id==='gemini');
 const modelOptions=Object.fromEntries(supported.map(c=>[c.id,{ids:namedPolicy.get(c.id),discover:canList(c.id)}]));
 let catalogBudget=0,catalogMinute=-1;
 const dailyCap=boundedInteger(env.OMH_DEMO_DAILY_LIMIT,20,100);
 const assets=await loadAssets(root);
 let active=0;
 let reading=0;
 let sharedActive=false;
 let sharedUsed=0;
 let day=-1;
 let used=0;
 const server=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'"+(customOrigins.length?" "+customOrigins.join(" "):"")+"; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  if(byok)res.setHeader('Permissions-Policy','local-network-access=(), local-network=(), loopback-network=()');
  try{
   if(req.url==='/healthz'&&req.method==='GET')return reply(res,200,{ok:true});
   const catalog=byok&&req.url==='/api/models';
   if(req.url!=='/api/chat'&&!catalog){
    const asset=assets.get(req.url);
    if(!asset)return reply(res,404,{error:'Not found'});
    if(req.method!=='GET'&&req.method!=='HEAD')return reply(res,405,{error:'Method not allowed'});
    res.writeHead(200,{'Content-Type':asset.type,'Content-Length':asset.bytes.length});
    return res.end(req.method==='HEAD'?undefined:asset.bytes);
   }
   if(!['GET','POST'].includes(req.method))return reply(res,405,{error:'Method not allowed'});
   const access=byok
    ? {ok:req.headers['sec-fetch-site']!=='cross-site',status:403}
    : verifyWebAccess({headers:{
    authorization:req.headers.authorization,'sec-fetch-site':req.headers['sec-fetch-site'],
   }},chatEnv);
   if(!access.ok)return reply(res,access.status,{error:byok?'Cross-site request denied':'Demo access token required or request denied'});
   const sentOrigin=req.headers.origin;
   if((sentOrigin!==undefined&&sentOrigin!==origin)||(req.method==='POST'&&sentOrigin===undefined&&!hasSameOriginReferer(req,origin))){
    return reply(res,403,{error:'Origin not allowed'});
   }
   if(catalog){
    if(req.method!=='POST')return reply(res,405,{error:'Use an explicit model-list request'});
    if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')return reply(res,415,{error:'JSON required'});
    if(active+reading>=4)return reply(res,429,{error:'Model lookup is busy'});
    const key=/^Bearer ([!-~]{8,512})$/.exec(req.headers.authorization??'')?.[1];
    if(!key)return reply(res,401,{error:'An explicit personal provider key is required'});
    reading++;
    const abort=new AbortController(),stop=()=>abort.abort();res.on('close',stop);
    try{
     const data=await readBody(req,256);
     const customClaude=data?.provider===ANTHROPIC_PROVIDER;
     const c=supported.find(x=>x.id===(customClaude?'anthropic':data?.provider));
     if(!c||!canList(c.id)||Object.keys(data).length!==1)return reply(res,400,{error:'Unsupported model lookup'});
     const minute=Math.floor(now()/60000);if(minute!==catalogMinute){catalogBudget=0;catalogMinute=minute;}
     if(catalogBudget>=24)return reply(res,429,{error:'Too many model lookups; try again shortly'});
     catalogBudget++;
     try{return reply(res,200,await listNamedModels(c,key,customClaude?ANTHROPIC_MODELS:namedPolicy.get(c.id),abort.signal,fetcher));}
     catch(err){return reply(res,err instanceof CatalogError?err.status:502,{error:'Could not read the provider model list'});}
    }finally{reading--;res.off('close',stop);}
   }
   if(req.method==='GET')return reply(res,200,byok?{providers,customOrigins,customAnthropicModels:ANTHROPIC_MODELS,modelOptions}:{providers});
   if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json'||
      req.headers.accept!=='application/x-ndjson')return reply(res,415,{error:'JSON input and streaming output required'});
   if(active+reading>=(byok?4:1))return reply(res,429,{error:'Chat is busy; try again shortly'});
   let body;
   reading++;
   try{body=await readBody(req,byok?limits.requestBytes:MAX_TEXT_BODY);}
   finally{reading--;}
   if(res.destroyed)return;
   const customAnthropic=byok&&body?.provider===ANTHROPIC_PROVIDER;
   const namedSelection=byok&&namedPolicy.has(body?.provider)&&Object.hasOwn(body,'model');
   if(!body||typeof body!=='object'||Array.isArray(body)||!Object.hasOwn(body,'provider')||!Object.hasOwn(body,'messages')||
      (namedSelection&&(!namedPolicy.get(body.provider).includes(body.model)||Object.keys(body).length!==3))||
      (customAnthropic?(Object.keys(body).length!==3||!validAnthropicModel(body.model)||!Array.isArray(body.messages)||body.messages.some(message=>message&&Object.hasOwn(message,'attachments'))):(!namedSelection&&Object.keys(body).length!==2))||
      (!byok&&(body.provider!=='gemini'||(Array.isArray(body.messages)&&body.messages.some(message=>message?.attachments))))||!checkMessages(body.messages)){
    return reply(res,400,{error:'Invalid demo chat request'});
   }
   let requestEnv=chatEnv;
   let provider=customAnthropic?'anthropic':body.provider;
   const shared=byok&&provider==='hosted-gemini';
   if(shared){
    if(!publicGeminiEnv)return reply(res,503,{error:'Shared Gemini is not enabled'});
    if(req.headers.authorization!==undefined)return reply(res,400,{error:'Shared Gemini does not accept a visitor key'});
    if(sharedActive)return reply(res,429,{error:'Shared Gemini is busy; try again shortly'});
    requestEnv=publicGeminiEnv;
    provider='gemini';
   }else if(byok){
    const config=supported.find(candidate=>candidate.id===provider);
    if(!config)return reply(res,400,{error:'Select a supported hosted provider'});
    const credential=/^Bearer ([!-~]{8,512})$/.exec(req.headers.authorization??'')?.[1];
    if(!credential)return reply(res,401,{error:'Enter your own provider API key'});
    // Do not inherit the host environment, shared secrets, or desktop overrides.
    requestEnv=Object.freeze({[config.key]:credential,...((customAnthropic||namedSelection)?{[config.modelKey]:body.model}:{})});
   }
   if(active>=(byok?4:1))return reply(res,429,{error:'Chat is busy; try again shortly'});
   const current=Math.floor(now()/86400000);
   if(current!==day){day=current;used=0;sharedUsed=0;}
   if(shared&&sharedUsed>=publicGeminiCap)return reply(res,429,{error:'Shared Gemini daily limit reached; use your own provider key'});
   if(!shared&&used>=dailyCap)return reply(res,429,{error:'Demo daily request limit reached'});
   if(shared){sharedActive=true;sharedUsed++;}
   else used++;
   active++;
   try{
    // Forward only protocol metadata to the shared chat handler for BYOK.
    const chatHeaders=byok?{'content-type':req.headers['content-type'],accept:req.headers.accept}:req.headers;
    await handleChat({method:'POST',headers:chatHeaders,body:{provider,messages:body.messages}},adaptResponse(res),{
     env:requestEnv,fetcher,accessCheck:()=>access,streamResponse:res,timeoutMs:65000,logProviderErrors:!byok,
     systemPrompt:'Answer in Markdown. Do not include remote images.',
    });
   }finally{active--;if(shared)sharedActive=false;}
  }catch(error){
   if(!res.headersSent&&!res.destroyed)reply(res,error.status===413?413:400,{error:'Invalid or oversized request'});
   else if(!res.writableEnded&&!res.destroyed)res.destroy();
  }
 });
 return server;
}
