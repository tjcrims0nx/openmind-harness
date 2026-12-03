// No provider credentials or inference. The browser test releases the second
// delta over stdin only after it sees the first component in the real UI.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startDashboardServer} from '../../scripts/omh-dashboard.mjs';

let interruptedSignal;
async function chatFetcher(url,options) {
 assert.equal(url,'http://127.0.0.1:11434/v1/chat/completions');
 assert.equal(options.headers.Authorization,undefined);
 const request=JSON.parse(options.body);
 assert.equal(request.stream,true);
 if(request.messages.at(-1).content==='Start another report')interruptedSignal=options.signal;
 if(request.messages.at(-1).content==='My next question')assert.ok(interruptedSignal?.aborted,'Stop must abort the upstream request');
 assert.match(request.messages[0].content,/BarChart/);
 const prompt=request.messages.at(-1).content;
 const turn=/^History turn (\d+)$/.exec(prompt);
 if(turn || prompt==='Long report' || prompt==='Summarize the ending'){
  let content='Summary delivered.';
  if(turn)content='Answer '+turn[1];
  if(prompt==='Long report')content='Report start. '+ 'Detail. '.repeat(1200)+'Report end.';
  const event=JSON.stringify({choices:[{delta:{content}}]});
  return new Response('data: '+event+'\n\ndata: [DONE]\n\n');
 }
 const encoder=new TextEncoder();
 const stream=new ReadableStream({
  async start(controller){
   const delta=content=>controller.enqueue(encoder.encode('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n'));
   if(prompt==='Scroll through a report'){
    for(const section of ['Opening','Middle','Closing']){
     delta('\n\n'+section+'\n\n'+('A line in the report.\n\n').repeat(36));
     if(section!=='Closing')await once(process.stdin,'data',{signal:options.signal});
    }
    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    controller.close();
    return;
   }
   if(prompt==='Disconnect mid-reply'){
    delta('A visible partial answer.');
    await once(process.stdin,'data',{signal:options.signal});
    controller.close();
    return;
   }
   delta('root = Stack([title, details])\ntitle = TextContent("Visible before completion", "large-heavy")\n');
   await once(process.stdin,'data',{signal:options.signal});
   delta('details = Table([Col("Phase", ["Finished"])])\n');
   controller.enqueue(encoder.encode('data: [DONE]\n\n'));
   controller.close();
  }
 });
 return new Response(stream);
}
const {server}=await startDashboardServer(process.argv[2],{port:0,workspace:process.argv[2],chatEnv:{OMH_OLLAMA_MODEL:'fixture:local'},chatFetcher});
console.log('http://127.0.0.1:'+server.address().port);
