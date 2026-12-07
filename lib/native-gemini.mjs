/** Internal Gemini transport. Returns proposals only; never executes tools. */
import {configs,configured,safeModel} from './provider-config.mjs';
const config=configs.find(c=>c.id==='gemini');
const MAX_REQUEST=131072, MAX_RESPONSE=1048576;

export async function generateGeminiTurn({contents,system,tools=[]}={},
 {env=process.env,signal,timeoutMs=25000,fetchImpl=fetch}={}){
 if(!configured(env,config))throw new Error('Gemini is not configured');
 if(!Array.isArray(contents)||!contents.length||contents.length>64||
    contents.some(c=>!c||!['user','model'].includes(c.role)||!Array.isArray(c.parts)||!c.parts.length)||
    typeof system!=='string'||!system.trim()||system.length>16000||
    !Array.isArray(tools)||tools.length>32)throw new TypeError('Invalid native Gemini request');
 if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>180000)throw new RangeError('Invalid provider timeout');
 const model=safeModel(env,config);
 const body=JSON.stringify({contents,systemInstruction:{parts:[{text:system}]},
  ...(tools.length?{tools:[{functionDeclarations:tools}]}:{}),generationConfig:{maxOutputTokens:4096,candidateCount:1}});
 if(Buffer.byteLength(body)>MAX_REQUEST)throw new Error('Native Gemini request exceeds limit');
 const deadline=AbortSignal.timeout(timeoutMs);
 const combined=signal?AbortSignal.any([signal,deadline]):deadline;
 try{
  combined.throwIfAborted();
  const response=await fetchImpl(config.url+encodeURIComponent(model)+':generateContent',{
   method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':env[config.key]},
   body,redirect:'error',signal:combined});
  if(!response.ok){await response.body?.cancel();throw new Error('Gemini request failed (HTTP '+response.status+')');}
  if(!response.body)throw new Error('Gemini returned no body');
  let size=0;const chunks=[];
  for await(const chunk of response.body){
   size+=chunk.byteLength;
   if(size>MAX_RESPONSE)throw new Error('Gemini response exceeds limit');
   chunks.push(Buffer.from(chunk));
  }
  combined.throwIfAborted();
  let data;
  try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new Error('Invalid Gemini response JSON');}
  const candidate=data?.candidates?.[0];
  const content=candidate?.content;
  if(data?.promptFeedback?.blockReason||candidate?.finishReason!=='STOP'||content?.role!=='model'||
    !Array.isArray(content.parts)||!content.parts.length||content.parts.length>128)throw new Error('Gemini turn did not complete');
  const calls=[];const text=[];
  for(const part of content.parts){
   if(!part||typeof part!=='object')throw new Error('Invalid Gemini response part');
   if(part.functionCall!==undefined){
    const call=part.functionCall;
    if(part.thought||!call||typeof call.name!=='string'||!/^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/.test(call.name)||
       !call.args||typeof call.args!=='object'||Array.isArray(call.args))throw new Error('Invalid Gemini function proposal');
    calls.push({name:call.name,args:call.args,...(typeof call.id==='string'?{id:call.id}:{})});
   }else if(typeof part.text==='string'){
    if(!part.thought)text.push(part.text);
   }else throw new Error('Unsupported Gemini response part');
  }
  if(!calls.length&&!text.join('').trim())throw new Error('Gemini returned no visible result');
  return {model,content,text:text.join(''),calls};
 }catch(error){
  if(signal?.aborted)throw signal.reason;
  if(deadline.aborted)throw new Error('Gemini request timed out');
  // Transport errors can include credentials or request content; do not expose causes.
  if(error instanceof Error&&/^(Gemini (request failed \(HTTP \d{3}\)|returned no body|response exceeds limit|turn did not complete|returned no visible result)|Invalid Gemini (response JSON|response part|function proposal)|Unsupported Gemini response part)$/.test(error.message))throw error;
  throw new Error('Gemini transport failed');
 }
}
