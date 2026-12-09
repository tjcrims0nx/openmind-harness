// Convert provider SSE into a bounded stream of plain text deltas.
function failure(message,code){return Object.assign(new Error(message),{code});}
function decodeEvent(payload,provider){
 if(payload==='[DONE]')return {done:true};
 let event;
 try{event=JSON.parse(payload);}catch{throw failure('Invalid provider event','invalid-event');}
 if(!event||typeof event!=='object')throw failure('Invalid provider event','invalid-event');
 if(event.error||event.type==='error')throw failure('Provider stream failed','upstream-error');
 if(event.type==='message_stop')return {done:true};
 const candidate=event.candidates?.[0];
 const choice=event.choices?.[0];
 const delta=provider==='gemini'?candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('')
   :provider==='anthropic'?event.delta?.text:choice?.delta?.content;
 // A documented terminal reason is positive completion evidence; EOF alone
 // is never success. Compatibility streams may also end with [DONE].
 const done=provider==='gemini'?Boolean(candidate?.finishReason&&candidate.finishReason!=='FINISH_REASON_UNSPECIFIED')
   :provider==='gemini-compatible'&&['stop','length'].includes(choice?.finish_reason);
 return {delta,done};
}
export async function* chatDeltas(body,provider){
 const reader=body.pipeThrough(new TextDecoderStream()).getReader();
 let buffer='',data=[],size=0;
 const append=line=>{
  if(!line.startsWith('data:'))return;
  const field=line.slice(5).trimStart();
  size+=field.length+1;
  if(size>131072)throw failure('Oversized provider event','oversized');
  data.push(field);
 };
 try{
  while(true){
   const {value,done}=await reader.read();
   if(done){
    // Some upstreams close after the final complete JSON event without
    // its blank-line separator. Accept only an explicit completion marker.
    if(buffer)append(buffer.replace(/\r$/,''));
    if(data.length){
     const event=decodeEvent(data.join('\n'),provider);
     if(event.done){if(typeof event.delta==='string'&&event.delta)yield event.delta;return;}
    }
    throw failure('Incomplete provider stream','incomplete');
   }
   buffer+=value;
   let end;
   while((end=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,end).replace(/\r$/,'');
    buffer=buffer.slice(end+1);
    append(line);
    if(line||!data.length)continue;
    const event=decodeEvent(data.join('\n'),provider);
    data=[];size=0;
    if(typeof event.delta==='string'&&event.delta)yield event.delta;
    if(event.done)return;
   }
   if(buffer.length>131072)throw failure('Oversized provider line','oversized');
  }
 }finally{
  await reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}
