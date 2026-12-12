import test from 'node:test';
import assert from 'node:assert/strict';
import {handleChat,checkMessages,makeRequest} from '../lib/omh-chat.mjs';

const text={name:'notes.txt',type:'text/plain',data:Buffer.from('uniquely selected contents').toString('base64')};
const pdf={name:'notes.pdf',type:'application/pdf',data:Buffer.from('%PDF-1.5\nfixture').toString('base64')};
const image={name:'photo.png',type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/GQAAAABJRU5ErkJggg=='};
const m=(...attachments)=>[{role:'user',content:'',attachments}];

test('attachment-only chat validates inline file data and bounds the whole conversation',()=>{
 assert.deepEqual(checkMessages(m(text,pdf,image)),m(text,pdf,image));
 for(const file of [{...image,data:'https://example.com/photo.png'},{...pdf,data:text.data},{...text,name:'../notes.txt'},
  {...text,path:'/tmp/foo'},{...text,data:'abc!'}, {...text,type:'application/x-binary'}, {...text,data:Buffer.alloc(262145,65).toString('base64')}]){
  assert.equal(checkMessages(m(file)),null);
 }
 assert.equal(checkMessages(m(...Array(9).fill(image))),null);
 assert.equal(checkMessages([...m(image),{role:'assistant',content:'hello',attachments:[text]},...m(text)]),null);
});
test('image, PDF and document content reach native Gemini, Anthropic and OpenAI payloads',()=>{
 const files=m(image,pdf,text);
 const request=id=>makeRequest({id,url:'https://fixture.invalid/'},'key','model',files,{},true,'system').body;
 const g=request('gemini').contents[0].parts;
 assert.deepEqual(g[1].inlineData,{mimeType:image.type,data:image.data});
 assert.deepEqual(g[3].inlineData,{mimeType:pdf.type,data:pdf.data});
 assert.match(g[4].text,/uniquely selected contents/);
 const a=request('anthropic').messages[0].content;
 assert.equal(a[1].source.data,image.data);assert.equal(a[3].type,'document');assert.equal(a[3].source.data,pdf.data);
 const o=request('openai').messages[1].content;
 assert.equal(o[1].image_url.url,'data:image/png;base64,'+image.data);assert.equal(o[3].file.filename,pdf.name);
 assert.equal(o[3].file.file_data,'data:application/pdf;base64,'+pdf.data);
 const local=makeRequest({id:'ollama'},'', 'local',m(text),{},false,'').body;
 assert.equal(local.messages[0].content,'File: notes.txt\nuniquely selected contents');
});
test('unsupported PDF provider gets an actionable error before any request leaves OMH',async()=>{
 const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
 await handleChat({method:'POST',headers:{'content-type':'application/json'},body:{provider:'ollama',messages:m(pdf)}},res,{
  env:{OMH_OLLAMA_MODEL:'text'},accessCheck:()=>({ok:true}),fetcher:()=>assert.fail('Unexpected provider call')
 });
 assert.equal(res.code,422);assert.match(res.data.error,/PDF/);
});
