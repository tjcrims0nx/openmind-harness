// Convert provider SSE into a bounded stream of plain text deltas.
function failure(message,code){return Object.assign(new Error(message),{code});}
function decodeEvent(payload,provider){
 if(payload==='[DONE]'){
  if(provider==='gemini'||provider==='anthropic')throw failure('Incomplete provider stream','incomplete');
  return {done:true};
 }
 let event;
 try{event=JSON.parse(payload);}catch{throw failure('Invalid provider event','invalid-event');}
 if(!event||typeof event!=='object')throw failure('Invalid provider event','invalid-event');
 if(event.error||event.type==='error'){
  const error=failure('Provider stream failed','upstream-error');
  // Only a bounded numeric HTTP-style status is retained; never log the
  // provider's message, details, response body or request credentials.
  if(provider==='gemini'||provider==='gemini-compatible'){
   const status=event.error?.code;
   if(Number.isInteger(status)&&status>=400&&status<=599)error.upstreamStatus=status;
  }
  throw error;
 }
 const native=provider==='gemini',anthropic=provider==='anthropic';
 const candidate=event.candidates?.[0],choice=event.choices?.[0];
 const delta=native?candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('')
   :anthropic?event.delta?.text:choice?.delta?.content;
 if(native&&event.promptFeedback?.blockReason&&event.promptFeedback.blockReason!=='BLOCK_REASON_UNSPECIFIED')
  throw failure('Provider blocked the reply','upstream-error');
 const finish=native?candidate?.finishReason:anthropic?event.delta?.stop_reason:choice?.finish_reason;
 // A token cap is an incomplete *text* reply. Keep even a final text delta
 // attached to that frame, but never let a later transport marker mark it done.
 if(finish===(native?'MAX_TOKENS':anthropic?'max_tokens':'length'))return {delta,incomplete:true};
 const normal=native?finish==='STOP':anthropic?finish==='end_turn'||finish==='stop_sequence':finish==='stop';
 if(finish!=null&&!normal&&!(native&&finish==='FINISH_REASON_UNSPECIFIED'))
  throw failure('Provider reply did not complete','incomplete');
 // Keep each transport's established terminal marker contract. Ordinary
 // OpenAI-compatible streams terminate at [DONE], Anthropic at message_stop.
 const done=native||provider==='gemini-compatible'?normal:anthropic&&event.type==='message_stop';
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
     if((event.done||event.incomplete)&&typeof event.delta==='string'&&event.delta)yield event.delta;
     if(event.done)return;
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
    if(event.incomplete)throw failure('Provider reply did not complete','incomplete');
    if(event.done)return;
   }
   if(buffer.length>131072)throw failure('Oversized provider line','oversized');
  }
 }finally{
  await reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}
