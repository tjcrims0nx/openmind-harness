/** Authenticated, server-side provider chat for the OMH web UI.
 * The runtime keeps provider keys private. This route never accepts custom URLs,
 * header overrides, tool calls, arbitrary model names or provider credentials.
 * The `endpoints` option is a server-side map (provider id to base URL) used
 * only by tests to point at local mock endpoints; it is never read from the
 * request, so a client cannot redirect a provider call.
 */
import {configs,safeModel,configured,listChatProviders} from './provider-config.mjs';
export {listChatProviders};
import {approvedModels,catalogFailure,desktopProviders,discoverApprovedModels} from './provider-models.mjs';
import {validFiles,fileMessage,limits} from './chat-files.mjs';
import {chatDeltas} from './chat-stream.mjs';
import {timingSafeEqual} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';

function same(a,b){
 if(typeof a!=='string'||typeof b!=='string')return false;
 const x=Buffer.from(a),y=Buffer.from(b);
 return x.length===y.length&&timingSafeEqual(x,y);
}
export function verifyWebAccess(request,env=process.env){
 const token=env.OMH_WEB_ACCESS_TOKEN;
 if(typeof token!=='string'||Buffer.byteLength(token)<32)return {ok:false,status:503};
 const authorization=request.headers?.authorization;
 const provided=typeof authorization==='string'?/^Bearer (\S+)$/i.exec(authorization)?.[1]:undefined;
 if(!same(provided,token))return {ok:false,status:401};
 const origin=request.headers?.origin;
 const host=request.headers?.host;
 if(origin&&(!host||origin!==`https://${host}`))return {ok:false,status:403};
 if(!['same-origin','none',undefined].includes(request.headers?.['sec-fetch-site']))return {ok:false,status:403};
 return {ok:true,status:200};
}

const MAX_TOTAL=18000, MAX_MESSAGES=16;
export function checkMessages(messages){
 if(!Array.isArray(messages)||messages.length<1||messages.length>MAX_MESSAGES)return null;
 let size=0;
 const budget={count:0,size:0};
 for(const m of messages){
  if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(key=>key!=='role'&&key!=='content'&&key!=='attachments')||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||(!m.content.trim()&&!m.attachments)||m.content.length>8000)return null;
  if('attachments' in m&&(m.role!=='user'||!validFiles(m.attachments,budget)))return null;
  size+=m.content.length;
 }
 if(size>MAX_TOTAL||messages.at(-1).role!=='user')return null;
 return messages;
}
export function makeRequest(c,key,model,messages,endpoints,stream,system,geminiTransport='native'){
 const compatible=c.id==='gemini'&&stream&&!endpoints?.gemini&&geminiTransport==='compatible';
 const format=c.id==='anthropic'?'anthropic':c.id==='gemini'&&!compatible?'gemini':'openai';
 messages=messages.map(message=>fileMessage(message,format));
 const url=endpoints?.[c.id]||c.url;
 // Use the native Gemini streaming API by default. The compatibility route
 // has been observed closing after visible text without a terminal marker.
 // Keep it available only through an explicit server-side operator override;
 // never replay a partially delivered response or change provider/model.
 if(compatible){
  return {url:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
   headers:{Authorization:'Bearer '+key},
   body:{model,messages:[{role:'system',content:system},...messages],max_tokens:4096,stream:true},
   streamProtocol:'gemini-compatible'};
 }
 if(c.id==='anthropic')return {url,headers:{'x-api-key':key,'anthropic-version':'2023-06-01'},body:{model,max_tokens:1024,messages,...(stream?{stream,system}:{})}};
 if(c.id==='gemini')return {url:url+encodeURIComponent(model)+(stream?':streamGenerateContent?alt=sse':':generateContent'),headers:{'x-goog-api-key':key},body:{...(stream?{systemInstruction:{parts:[{text:system}]}}:{}),contents:messages.map(m=>({role:m.role==='assistant'?'model':'user',parts:Array.isArray(m.content)?m.content:[{text:m.content}]})),generationConfig:{maxOutputTokens:stream?4096:1024}}};
 return {url,headers:c.id==='ollama'?{}:{Authorization:'Bearer '+key},body:{model,messages:stream?[{role:'system',content:system},...messages]:messages,max_tokens:1024,stream}};
}
function extractText(c,result){
 if(c.id==='anthropic')return result?.content?.filter(x=>x?.type==='text').map(x=>x.text).join('\n');
 if(c.id==='gemini')return result?.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join('\n');
 const text=result?.choices?.[0]?.message?.content;
 return typeof text==='string'?text:undefined;
}
// Retry only explicit rate-limit or temporary-unavailability responses before streaming starts.
export function geminiRetryDelay(retryAfter,attempt,remainingMs,now=Date.now()){
 if(!Number.isInteger(attempt)||attempt<0||attempt>=2||!Number.isFinite(remainingMs))return null;
 const value=typeof retryAfter==='string'?retryAfter.trim():'';
 let delay=1000*2**attempt;
 if(/^\d+$/.test(value))delay=Number(value)*1000;
 else if(value){
  const date=Date.parse(value);
  if(Number.isFinite(date))delay=Math.max(0,date-now);
 }
 // Leave time for the next request; do not shorten a provider's requested wait.
 return Number.isFinite(delay)&&delay+1000<remainingMs?delay:null;
}
export async function handleChat(req,res,{env=process.env,fetcher=fetch,accessCheck=verifyWebAccess,endpoints,streamResponse,systemPrompt,timeoutMs,desktopModels=false}={}){
 res.setHeader('Cache-Control','no-store');
 res.setHeader('X-Content-Type-Options','nosniff');
 if(!['GET','POST'].includes(req.method))return res.status(405).json({error:'Method not allowed'});
 const access=accessCheck(req,env);
 if(!access.ok)return res.status(access.status).json({error:access.status===503?'Dashboard access not configured':'Unauthorized'});
 if(req.method==='GET')return res.status(200).json({providers:desktopModels?desktopProviders(env):listChatProviders(env)});
 if(req.headers?.['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')return res.status(415).json({error:'JSON required'});
 const body=req.body;
 if(desktopModels && body && body.operation==='discover-models'){
  if(Object.keys(body).sort().join(',')!=='operation,provider')return res.status(400).json({error:'Invalid model discovery request'});
  const c=configs.find(p=>p.id===body.provider);
  if(!c || !configured(env,c))return res.status(400).json({error:'Provider is not configured.'});
  const client=new AbortController(),onClose=()=>client.abort();
  streamResponse?.once?.('close',onClose);
  if(streamResponse?.destroyed)client.abort();
  try{
   const listing=await discoverApprovedModels(env,c,fetcher,client.signal);
   if(!client.signal.aborted)return res.status(200).json(listing);
  }catch(err){if(!client.signal.aborted)return res.status(502).json(catalogFailure(err));}
  finally{streamResponse?.off?.('close',onClose);}
  return;
 }
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>key!=='provider'&&key!=='messages'&&(!desktopModels||key!=='model')))return res.status(400).json({error:'Invalid chat request'});
 const c=configs.find(x=>x.id===body.provider);
 const messages=checkMessages(body.messages);
 if(!c||!messages||Buffer.byteLength(JSON.stringify(body))>(messages.some(m=>m.attachments)?limits.requestBytes:22000))return res.status(400).json({error:'Invalid provider or messages'});
 if(messages.some(m=>m.attachments?.some(f=>f.type==='application/pdf'))&&(!['openai','anthropic','gemini'].includes(c.id)||(c.id==='gemini'&&env.OMH_GEMINI_STREAM_TRANSPORT==='compatible')))return res.status(422).json({error:'Use native Gemini, OpenAI or Anthropic to read a PDF.'});
 const key=env[c.key];
 if(!configured(env,c))return res.status(503).json({error:'Selected provider is not configured on the server'});
 const explicit=Object.hasOwn(body,'model');
 if(explicit && !approvedModels(env,c).includes(body.model))return res.status(400).json({error:'Model is not approved for this provider.'});
 const model=explicit?body.model:safeModel(env,c);
 const stream=Boolean(streamResponse && req.headers?.accept==='application/x-ndjson');
 const upstream=makeRequest(c,key,model,messages,endpoints,stream,systemPrompt||'Reply in Markdown.',env.OMH_GEMINI_STREAM_TRANSPORT);
 const disconnect=new AbortController();
 const onClose=()=>disconnect.abort();
 if(stream)streamResponse.once('close',onClose);
 // The request deadline also covers consumption of the upstream SSE body.
 // Give Gemini's initial reasoning and subsequent deltas room to finish;
 // all requests still have a hard deadline and abort on client disconnect.
 const geminiStream=stream&&c.id==='gemini';
 const budget=timeoutMs ?? (c.id==='ollama'?180000:geminiStream?75000:25000);
 const deadline=AbortSignal.timeout(budget);
 const started=performance.now();
 const signal=AbortSignal.any([disconnect.signal,deadline]);
 try{
  let answer;
  for(let attempt=0;;attempt++){
   signal.throwIfAborted();
   answer=await fetcher(upstream.url,{method:'POST',headers:{'Content-Type':'application/json',...upstream.headers},body:JSON.stringify(upstream.body),redirect:'error',signal});
   if(c.id!=='gemini'||![429,503].includes(answer.status))break;
   const delay=geminiRetryDelay(answer.headers?.get('retry-after'),attempt,budget-(performance.now()-started));
   if(delay===null)break;
   // Release the rejected HTTP response before another attempt; never read or
   // log its body, and never retry a response once a stream has started.
   await answer.body?.cancel();
   await sleep(delay,undefined,{signal});
  }
  if(!answer.ok){
   await answer.body?.cancel();
   return res.status(502).json({error:'Provider request failed (HTTP '+answer.status+')'});
  }
  if(stream){
   streamResponse.setHeader('Content-Type','application/x-ndjson; charset=utf-8');
   let size=0,hasText=false;
   for await(const delta of chatDeltas(answer.body,upstream.streamProtocol||c.id)){
    size+=delta.length;
    if(size>20000)throw Error('Oversized answer');
    if(!hasText&&delta.trim())hasText=true;
    streamResponse.write(JSON.stringify({delta})+'\n');
   }
   if(!hasText)throw Error('Empty answer');
   return streamResponse.end(JSON.stringify({done:true,model})+'\n');
  }
  const data=await answer.json();
  const text=extractText(c,data);
  if(typeof text!=='string'||!text.trim())return res.status(502).json({error:'Provider returned no text'});
  return res.status(200).json({provider:c.id,model,text:text.slice(0,20000)});
 }catch(error){
  if(streamResponse?.destroyed||disconnect.signal.aborted)return;
  if(deadline.aborted){
   if(streamResponse?.headersSent)return streamResponse.end(JSON.stringify({error:'Provider response timed out',code:'provider-timeout'})+'\n');
   return res.status(504).json({error:'Provider response timed out.'});
  }
  if(streamResponse?.headersSent){
   const reason=['incomplete','invalid-event','upstream-error','oversized'].includes(error?.code)?error.code:'transport';
   const status=error?.upstreamStatus;
   console.error('OMH chat stream interrupted:',c.id,reason,...(Number.isInteger(status)&&status>=400&&status<=599?['upstream-status='+status]:[]));
   return streamResponse.end(JSON.stringify({error:'Provider stream interrupted',code:reason})+'\n');
  }
  console.error('OMH chat provider request failed:',error?.name||'Error');
  return res.status(502).json({error:'Provider unavailable; check server configuration'});
 } finally {
  if(stream)streamResponse.off('close',onClose);
 }
}
