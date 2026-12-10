import assert from 'node:assert/strict';
import test from 'node:test';
import {chatDeltas} from '../lib/chat-stream.mjs';

async function collect(provider,data) {
 const bytes=new TextEncoder().encode(data);
 const stream=new ReadableStream({start(controller){
  for(const byte of bytes)controller.enqueue(Uint8Array.of(byte));
  controller.close();
 }});
 const parts=[];
 for await(const part of chatDeltas(stream,provider))parts.push(part);
 return parts;
}

for(const [provider,events] of [
 ['openai',[{choices:[{delta:{content:'café'}}]},'[DONE]']],
 ['anthropic',[{delta:{text:'café'}},{type:'message_stop'}]],
 ['gemini',[{candidates:[{content:{parts:[{text:'internal',thought:true},{text:'café'}]},finishReason:'STOP'}]}]]
]){
 test(provider+' stream reassembles fragmented UTF-8 and CRLF frames',async()=>{
  const data=events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\r\n\r\n').join('');
  assert.deepEqual(await collect(provider,data),['café']);
 });
}
test('unfinished and error streams fail without forwarding upstream details',async()=>{
 await assert.rejects(collect('openai','data: {"choices":[]}\n\n'),/Incomplete/);
 await assert.rejects(collect('anthropic','data: {"type":"error","error":"private"}\n\n'),/^Error: Provider stream failed$/);
});

test('Gemini compatible stream uses explicit finish reason without inventing completion',async()=>{
 const first='data: '+JSON.stringify({choices:[{delta:{content:'ORBIT ',reasoning_content:'private'}}]})+'\n\n';
 const final='data: '+JSON.stringify({choices:[{delta:{content:'complete'},finish_reason:'stop'}]});
 assert.deepEqual(await collect('gemini-compatible',first+final),['ORBIT ','complete']);
 await assert.rejects(collect('gemini-compatible',first),{code:'incomplete'});
 await assert.rejects(collect('gemini-compatible',first+'data: {"choices":['),{code:'invalid-event'});
});
test('native Gemini accepts complete terminal event at EOF but not unfinished generation',async()=>{
 const final='data: '+JSON.stringify({candidates:[{content:{parts:[{text:'answer'}]},finishReason:'STOP'}]});
 assert.deepEqual(await collect('gemini',final),['answer']);
 const nonterminal='data: '+JSON.stringify({candidates:[{content:{parts:[{text:'partial'}]},finishReason:'FINISH_REASON_UNSPECIFIED'}]})+'\n\n';
 await assert.rejects(collect('gemini',nonterminal),{code:'incomplete'});
});


test('Gemini blocked, capped, or abnormal terminal reasons never report success',async()=>{
 const frame=e=>'data: '+JSON.stringify(e)+'\n\n';
 const partial=frame({candidates:[{content:{parts:[{text:'partial'}]}}]});
 for(const finishReason of ['MAX_TOKENS','SAFETY','RECITATION','OTHER','UNKNOWN_REASON']){
  await assert.rejects(collect('gemini',partial+frame({candidates:[{finishReason}]})),{code:'incomplete'});
 }
 await assert.rejects(collect('gemini',partial+'data: [DONE]\n\n'),{code:'incomplete'});
 await assert.rejects(collect('gemini',frame({promptFeedback:{blockReason:'SAFETY'}})),{code:'upstream-error'});
 await assert.rejects(collect('gemini-compatible',frame({choices:[{delta:{content:'partial'},finish_reason:'length'}]})+'data: [DONE]\n\n'),{code:'incomplete'});
 await assert.rejects(collect('gemini-compatible',frame({choices:[{finish_reason:'content_filter'}]})),{code:'incomplete'});
 assert.deepEqual(await collect('gemini',partial+frame({candidates:[{finishReason:'STOP'}]})),['partial']);
});
test('Gemini upstream diagnostics retain only a bounded numeric status',async()=>{
 const frame=e=>'data: '+JSON.stringify(e)+'\n\n';
 for(const provider of ['gemini','gemini-compatible']){
  for(const status of [429,500,503]){
   await assert.rejects(collect(provider,frame({error:{code:status,message:'private payload',details:['private credential']}})),error=>{
    assert.equal(error.message,'Provider stream failed');
    assert.equal(error.code,'upstream-error');
    assert.equal(error.upstreamStatus,status);
    assert.doesNotMatch(JSON.stringify(error),/private/);
    return true;
   });
  }
  for(const code of ['secret',200,600,429.5]){
   await assert.rejects(collect(provider,frame({error:{code,message:'private'}})),error=>error.code==='upstream-error'&&error.upstreamStatus===undefined);
  }
 }
});
