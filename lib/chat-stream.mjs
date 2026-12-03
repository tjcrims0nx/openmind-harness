// Convert provider SSE into a bounded stream of plain text deltas.
export async function* chatDeltas(body, provider) {
 const reader = body.pipeThrough(new TextDecoderStream()).getReader();
 let buffer = '', data = [], size = 0;
 try {
  while (true) {
   const {value, done} = await reader.read();
   if (done) throw Error('Incomplete provider stream');
   buffer += value;
   let end;
   while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0,end).replace(/\r$/, '');
    buffer = buffer.slice(end+1);
    if (line.startsWith('data:')) {
     const field = line.slice(5).trimStart();
     size += field.length + 1;
     if (size > 131072) throw Error('Oversized provider event');
     data.push(field);
    }
    if (line || !data.length) continue;
    const payload = data.join('\n');
    data = []; size = 0;
    if (payload === '[DONE]') return;
    const event = JSON.parse(payload);
    if (event.error || event.type === 'error') throw Error('Provider stream failed');
    if (event.type === 'message_stop') return;
    const candidate = event.candidates?.[0];
    const delta = provider === 'gemini' ? candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text || '').join('')
      : provider === 'anthropic' ? event.delta?.text : event.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta) yield delta;
    if (provider === 'gemini' && candidate?.finishReason) return;
   }
   if (buffer.length > 131072) throw Error('Oversized provider line');
  }
 } finally {
  await reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
}
