// No provider credentials or inference. The browser test releases the second
// delta over stdin only after it sees the first component in the real UI.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startDashboardServer} from '../../scripts/omh-dashboard.mjs';

async function chatFetcher(url,options) {
 assert.equal(url,'http://127.0.0.1:11434/v1/chat/completions');
 assert.equal(options.headers.Authorization,undefined);
 const request=JSON.parse(options.body);
 assert.equal(request.stream,true);
 assert.match(request.messages[0].content,/BarChart/);
 const encoder=new TextEncoder();
 const stream=new ReadableStream({
  async start(controller){
   const delta=content=>controller.enqueue(encoder.encode('data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n'));
   delta('root = Stack([title, details])\ntitle = TextContent("Visible before completion", "large-heavy")\n');
   await once(process.stdin,'data');
   delta('details = Table([Col("Phase", ["Finished"])])\n');
   controller.enqueue(encoder.encode('data: [DONE]\n\n'));
   controller.close();
  }
 });
 return new Response(stream);
}
const {server}=await startDashboardServer(process.argv[2],{port:0,workspace:process.argv[2],chatEnv:{OMH_OLLAMA_MODEL:'fixture:local'},chatFetcher});
console.log('http://127.0.0.1:'+server.address().port);
