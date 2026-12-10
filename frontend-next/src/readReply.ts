export async function readReply(response: Response, update: (text:string)=>void) {
 if (!response.body) throw Error('Empty response stream.');
 const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
 let buffer = '', text = '';
 try {
  while (true) {
   const chunk = await reader.read();
   if (chunk.done) throw Error('Reply ended before completion.');
   buffer += chunk.value;
   let end;
   while ((end=buffer.indexOf('\n')) >= 0) {
    const event=JSON.parse(buffer.slice(0,end));
    buffer=buffer.slice(end+1);
    if (event.error) throw Error(event.code === 'provider-timeout' ? 'Provider response timed out.' : 'Provider stream interrupted.');
    if (event.done === true && text) return {text,model:event.model};
    if (typeof event.delta !== 'string') throw Error('Invalid reply stream.');
    text+=event.delta;
    if(text.length>20000) throw Error('Reply too large.');
    update(text);
   }
   if(buffer.length>131072) throw Error('Invalid reply stream.');
  }
 } finally {
  await reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}
