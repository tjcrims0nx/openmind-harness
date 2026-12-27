import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {handleChat} from '../lib/omh-chat.mjs';
import {createPersonalSession,personalProviderInfo} from '../lib/personal-provider-session.mjs';
import {readReply} from '../frontend-next/src/readReply.ts';

const frame=o=>'data: '+(typeof o==='string'?o:JSON.stringify(o))+'\n\n';
const oa=(text,reason)=>({choices:[{delta:{content:text},finish_reason:reason}]});
const an=text=>({type:'content_block_delta',delta:{type:'text_delta',text}});
const reason=r=>({type:'message_delta',delta:{stop_reason:r}});
const stop={type:'message_stop'};
const gm=(text,finishReason)=>({candidates:[{content:{parts:[{text}]},finishReason}]});
const env={OPENAI_API_KEY:'fixture',ANTHROPIC_API_KEY:'fixture',GEMINI_API_KEY:'fixture',GROQ_API_KEY:'fixture'};
async function send(provider,serve,timeoutMs=2000){
 const req={method:'POST',headers:{'content-type':'application/json',accept:'application/x-ndjson'},
  body:{provider,messages:[{role:'user',content:'Hello'}]}};
 const frames=[];let calls=0,json;
 const res=Object.assign(new EventEmitter(),{statusCode:200,headersSent:false,
  setHeader(){},status(n){this.statusCode=n;return this;},json(v){json=v;this.headersSent=true;},
  write(s){frames.push(JSON.parse(s));this.headersSent=true;},end(s){this.write(s);}});
 await handleChat(req,res,{env,accessCheck:()=>({ok:true}),desktopModels:true,streamResponse:res,timeoutMs,
  fetcher:async(_url,{signal})=>{calls++;return typeof serve==='string'?new Response(serve):serve(signal);}});
 assert.equal(calls,1,'must not replay the request');
 assert.equal(res.listenerCount('close'),0,'disconnect listener leaked');
 return {frames,status:res.statusCode,json};
}
for(const [provider,events] of [
 ['openai',[oa('hello'),oa('!','stop'),'[DONE]']],
 ['anthropic',[an('hello'),an('!'),reason('end_turn'),stop]],
 ['anthropic',[an('hello'),an('!'),reason('stop_sequence'),stop]],
 ['gemini',[gm('hello'),gm('!','STOP')]]
])test(provider+' normal completion: '+JSON.stringify(events.at(-2)),async()=>{
 const {frames,status}=await send(provider,events.map(frame).join(''));assert.equal(status,200);
 assert.deepEqual(frames.slice(0,-1),[{delta:'hello'},{delta:'!'}]);assert.equal(frames.at(-1).done,true);
});
for(const [provider,events] of [
 ['openai',[oa('partial'),oa(' tail','length'),'[DONE]']],
 ['groq',[oa('partial'),oa(' tail','length'),'[DONE]']],
 ['anthropic',[an('partial'),an(' tail'),reason('max_tokens'),stop]],
 ['gemini',[gm('partial'),gm(' tail','MAX_TOKENS')]]
])test(provider+' cap keeps every visible delta but never completes',async()=>{
 const {frames}=await send(provider,events.map(frame).join(''));
 assert.deepEqual(frames.map(v=>v.delta).filter(Boolean),['partial',' tail']);
 assert.equal(frames.at(-1).code,'incomplete');assert.ok(!frames.some(v=>v.done));
 const updates=[];
 const reply=new Response(frames.map(f=>JSON.stringify(f)+'\n').join(''));
 await assert.rejects(readReply(reply,v=>updates.push(v)),/interrupted/);
 assert.deepEqual(updates,['partial','partial tail']);
});
test('EOF after a fully parsed capped final delta still preserves that delta',async()=>{
 const {frames}=await send('openai',frame(oa('prior'))+frame(oa(' tail','length')).trimEnd());
 assert.deepEqual(frames.slice(0,-1),[{delta:'prior'},{delta:' tail'}]);assert.equal(frames.at(-1).code,'incomplete');
});
for(const [provider,events] of [
 ['openai',[oa('prior'),oa('hidden','content_filter'),'[DONE]']],
 ['gemini',[gm('prior'),gm('hidden','SAFETY')]],
 ['anthropic',[an('prior'),reason('tool_use'),stop]],
 ['anthropic',[an('prior'),'[DONE]']],
 ['openai',[oa('prior')]]
])test(provider+' unhandled or missing terminal is not success: '+JSON.stringify(events.at(-1)),async()=>{
 const {frames}=await send(provider,events.map(frame).join(''));
 assert.deepEqual(frames.slice(0,-1),[{delta:'prior'}]);assert.equal(frames.at(-1).code,'incomplete');
});
for(const [label,events] of [['empty body',[]],['empty terminal',['[DONE]']]])
 test(label+' never emits done',async()=>{
  const {status,frames}=await send('openai',events.map(frame).join(''));assert.equal(status,502);assert.deepEqual(frames,[]);
 });
for(const provider of ['openai','anthropic','gemini']){
 test(provider+' pre-response deadline is a 504',async()=>{
  const {status,json}=await send(provider,signal=>sleep(1000,undefined,{signal}),25);
  assert.equal(status,504);assert.deepEqual(json,{error:'Provider response timed out.'});
 });
 test(provider+' post-delta deadline keeps text and reports timeout',async()=>{
  const f=provider==='anthropic'?an('partial'):provider==='gemini'?gm('partial'):oa('partial');
  let timer;
  try {
   const {frames}=await send(provider,signal=>new Response(new ReadableStream({start(controller){
    controller.enqueue(new TextEncoder().encode(frame(f)));
    // Keep the fixture alive like an open HTTP socket until the abort occurs.
    timer=setTimeout(()=>controller.close(),1500);
    signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
   }})),40);
   assert.deepEqual(frames,[{delta:'partial'},{error:'Provider response timed out',code:'provider-timeout'}]);
  }finally{clearTimeout(timer);}
 });
}

test('whitespace-only terminal response must not become a complete reply',async()=>{
 const {frames}=await send('openai',[oa('  '),'[DONE]'].map(frame).join(''));
 assert.ok(!frames.some(f=>f.done));assert.ok(frames.at(-1).error);
});
for(const [provider,events] of [
 ['openai',[oa('partial'),oa(' tail','length'),'[DONE]']],
 ['anthropic',[an('partial'),an(' tail'),reason('max_tokens'),stop]]
])test('personal '+provider+' IPC retains cumulative text without replay or success',async()=>{
 const observed=[];let calls=0;
 const session=createPersonalSession({confirm:()=>true,emit:v=>observed.push(v.text),fetcher:async()=>{
  calls++;return new Response(events.map(frame).join(''));
 }});
 const endpoint=personalProviderInfo().find(c=>c.id===provider).endpoint;
 const {handle}=await session.configure({provider,endpoint,key:'fixture-only'});
 try{
  await assert.rejects(session.send({provider,handle,model:'fixture-model',messages:[{role:'user',content:'Hello'}]}),/interrupted/);
  assert.deepEqual(observed,['partial','partial tail']);assert.equal(calls,1);
 }finally{session.expire();}
});
