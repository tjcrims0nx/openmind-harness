/** Independent native agent session: text-only first stage.
 * No subprocess, shell, filesystem tools, or model-controlled tool execution.
 * Keep the existing agent backend until tool and workflow parity is verified.
 */
import {randomUUID} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {getProvider,configured,safeModel,makeRequest,extractText} from '../lib/native-providers.mjs';

const ROLES=Object.freeze({
 planner:'Produce a concrete implementation plan. Do not claim to execute actions.',
 implementer:'Provide implementation suggestions and code. Do not claim to modify files.',
 tester:'Propose tests and analyze supplied results. Do not claim to run tests.',
 reviewer:'Review the supplied material and report findings. Do not claim to inspect unavailable files.'
});
const aliases=Object.freeze({google:'gemini',moonshotai:'moonshot'});
const MAX_BYTES=1048576;
function selectModel(model,env){
 const requested=model??'google/'+safeModel(env,getProvider('gemini'));
 if(typeof requested!=='string'||!requested.includes('/'))throw Error('Invalid native agent model');
 const slash=requested.indexOf('/');
 const id=requested.slice(0,slash);
 const c=getProvider(Object.hasOwn(aliases,id)?aliases[id]:id);
 if(!c||!configured(env,c))throw Error('Native agent provider is not configured');
 const selected=safeModel(env,c);
 if(requested.slice(slash+1)!==selected)throw Error('Native agent model is not configured');
 return {c,selected};
}
async function readResponse(response,signal){
 if(!response.body)throw Error('Empty provider response');
 const reader=response.body.getReader();
 const chunks=[];
 let bytes=0;
 try{
  while(true){
   signal.throwIfAborted();
   const {done,value}=await reader.read();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>MAX_BYTES)throw Error('Native agent exceeded its output limit');
   chunks.push(Buffer.from(value));
  }
  signal.throwIfAborted();
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw Error('Invalid provider response');}
 }finally{
  await reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}
function validateCompletion(c,data){
 if(!data||typeof data!=='object'||data.error)throw Error('Provider did not complete the native agent session');
 if(c.id==='anthropic'){
  if(!Array.isArray(data.content)||data.content.some(part=>part?.type!=='text')||
    !['end_turn','stop_sequence'].includes(data.stop_reason))throw Error('Unsupported or incomplete native agent response');
 }else if(c.id==='gemini'){
  const candidate=data.candidates?.[0];
  if(!Array.isArray(candidate?.content?.parts)||candidate.content.parts.some(part=>typeof part?.text!=='string'||part.functionCall)||
    candidate.finishReason!=='STOP')throw Error('Unsupported or incomplete native agent response');
 }else{
  const choice=data.choices?.[0];
  if(choice?.message?.tool_calls||choice?.message?.function_call||choice?.finish_reason!=='stop')throw Error('Unsupported or incomplete native agent response');
 }
 const text=extractText(c,data);
 if(typeof text!=='string'||!text.trim())throw Error('Empty native agent answer');
 if(Buffer.byteLength(text)>MAX_BYTES)throw Error('Native agent exceeded its output limit');
 return text;
}
export async function runNativeAgent(
 {agent,prompt,workspace,model,approved=false,timeoutMs=180000}={},
 {signal,env=process.env,endpoints}={}
){
 if(approved!==true)throw Error('Native agent execution requires approval');
 if(!Object.hasOwn(ROLES,agent))throw Error('Unknown OMH agent');
 if(typeof prompt!=='string'||!prompt.trim()||prompt.length>16000)throw Error('Invalid agent prompt');
 if(typeof workspace!=='string'||!isAbsolute(workspace))throw Error('Absolute workspace path required');
 if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>600000)throw Error('Invalid agent timeout');
 signal?.throwIfAborted();
 const {c,selected}=selectModel(model,env);
 const deadline=AbortSignal.timeout(timeoutMs);
 const combined=signal?AbortSignal.any([signal,deadline]):deadline;
 const system=ROLES[agent]+' This session has no tool access.';
 const upstream=makeRequest(c,env[c.key],selected,[{role:'user',content:prompt}],endpoints,false,system);
 if(c.id==='anthropic')upstream.body.system=system;
 else if(c.id==='gemini')upstream.body.systemInstruction={parts:[{text:system}]};
 else upstream.body.messages.unshift({role:'system',content:system});
 const sessionID=randomUUID();
 try{
  const response=await fetch(upstream.url,{method:'POST',headers:{'Content-Type':'application/json',...upstream.headers},
   body:JSON.stringify(upstream.body),redirect:'error',signal:combined});
  if(!response.ok){await response.body?.cancel();throw Error('Provider request failed (HTTP '+response.status+')');}
  const data=await readResponse(response,combined);
  const text=validateCompletion(c,data);
  combined.throwIfAborted();
  const stdout=[{type:'step_start',sessionID},{type:'text',sessionID,part:{type:'text',text}},{type:'step_finish',sessionID}].map(event=>JSON.stringify(event)).join('\n')+'\n';
  if(Buffer.byteLength(stdout)>MAX_BYTES)throw Error('Native agent exceeded its output limit');
  return {exitCode:0,signal:null,stdout,stderr:'',timedOut:false,outputTruncated:false,sessionID,provider:c.id,model:selected,agent,capabilities:'text-only'};
 }catch(error){
  if(signal?.aborted)throw signal.reason;
  if(deadline.aborted)throw Error('Native agent timed out');
  if(error instanceof TypeError)throw Error('Native agent provider unavailable');
  throw error;
 }
}
