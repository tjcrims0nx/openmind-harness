/** Standalone, single-operator OpenUI chat. Never starts the desktop runtime. */
import {createServer} from 'node:http';
import {readFile, readdir} from 'node:fs/promises';
import {join, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkMessages, handleChat, listChatProviders, verifyWebAccess} from '../lib/omh-chat.mjs';
import {isMainModule} from '../modules/main-module.mjs';

const dist = fileURLToPath(new URL('../frontend-next/dist/', import.meta.url));
const MAX_BODY = 24000;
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

async function readBody(req){
 const length=req.headers['content-length'];
 if(length && Number(length)>MAX_BODY){req.resume();throw Object.assign(Error(),{status:413});}
 const parts=[];
 let total=0;
 // Stop buffering at the limit, and let Node discard remaining bytes.
 for await(const part of req.iterator({destroyOnReturn:false})){
  total+=part.length;
  if(total<=MAX_BODY)parts.push(part);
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
 const token=env.OMH_WEB_ACCESS_TOKEN;
 if(!/^[A-Za-z0-9_-]{43,128}$/.test(token??''))throw Error('Set a random OMH_WEB_ACCESS_TOKEN (at least 43 URL-safe characters).');
 if(!env.GEMINI_API_KEY?.trim()||!/^gemini-[A-Za-z0-9._-]{1,80}$/.test(env.OMH_CHAT_GEMINI_MODEL??'')){
  throw Error('Set GEMINI_API_KEY and OMH_CHAT_GEMINI_MODEL explicitly.');
 }
 const chatEnv=Object.freeze({
  OMH_WEB_ACCESS_TOKEN:token, GEMINI_API_KEY:env.GEMINI_API_KEY,
  OMH_CHAT_GEMINI_MODEL:env.OMH_CHAT_GEMINI_MODEL,
 });
 const providers=listChatProviders(chatEnv).filter(provider=>provider.id==='gemini');
 const dailyCap=boundedInteger(env.OMH_DEMO_DAILY_LIMIT,20,100);
 const assets=await loadAssets(root);
 let active=false;
 let day=-1;
 let used=0;
 const server=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  try{
   if(req.url==='/healthz'&&req.method==='GET')return reply(res,200,{ok:true});
   if(req.url!=='/api/chat'){
    const asset=assets.get(req.url);
    if(!asset)return reply(res,404,{error:'Not found'});
    if(req.method!=='GET'&&req.method!=='HEAD')return reply(res,405,{error:'Method not allowed'});
    res.writeHead(200,{'Content-Type':asset.type,'Content-Length':asset.bytes.length});
    return res.end(req.method==='HEAD'?undefined:asset.bytes);
   }
   if(!['GET','POST'].includes(req.method))return reply(res,405,{error:'Method not allowed'});
   const access=verifyWebAccess({headers:{
    authorization:req.headers.authorization,'sec-fetch-site':req.headers['sec-fetch-site'],
   }},chatEnv);
   if(!access.ok)return reply(res,access.status,{error:'Demo access token required or request denied'});
   const sentOrigin=req.headers.origin;
   if((sentOrigin!==undefined&&sentOrigin!==origin)||(req.method==='POST'&&sentOrigin===undefined&&!hasSameOriginReferer(req,origin))){
    return reply(res,403,{error:'Origin not allowed'});
   }
   if(req.method==='GET')return reply(res,200,{providers});
   if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json'||
      req.headers.accept!=='application/x-ndjson')return reply(res,415,{error:'JSON input and streaming output required'});
   const body=await readBody(req);
   if(res.destroyed)return;
   if(!body||typeof body!=='object'||Array.isArray(body)||
      Object.keys(body).length!==2||body.provider!=='gemini'||!checkMessages(body.messages)){
    return reply(res,400,{error:'Invalid demo chat request'});
   }
   if(active)return reply(res,429,{error:'One reply can stream at a time'});
   const current=Math.floor(now()/86400000);
   if(current!==day){day=current;used=0;}
   if(used>=dailyCap)return reply(res,429,{error:'Demo daily request limit reached'});
   used++;
   active=true;
   try{
    await handleChat({method:'POST',headers:req.headers,body},adaptResponse(res),{
     env:chatEnv,fetcher,accessCheck:()=>access,streamResponse:res,timeoutMs:65000,
     systemPrompt:'Answer in Markdown. Do not include remote images.',
    });
   }finally{active=false;}
  }catch(error){
   if(!res.headersSent&&!res.destroyed)reply(res,error.status===413?413:400,{error:'Invalid or oversized request'});
   else if(!res.writableEnded&&!res.destroyed)res.destroy();
  }
 });
 return server;
}

if(isMainModule(import.meta.url)){
 try{
  const server=await createDemoServer();
  const port=boundedInteger(process.env.PORT,10000,65535);
  server.on('error',error=>{console.error('Demo server failed:',error.code||'listen error');process.exitCode=1;});
  const host=process.env.RENDER_EXTERNAL_URL?'0.0.0.0':'127.0.0.1';
  server.listen(port,host,()=>console.log('OMH Render demo listening on port '+port));
 }catch(error){
  console.error('Demo configuration or build not ready:',error.message);
  process.exitCode=1;
 }
}
