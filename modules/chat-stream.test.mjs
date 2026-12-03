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
