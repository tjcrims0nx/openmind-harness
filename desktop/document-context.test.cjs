'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {validateShareRequest,prepareDocumentMessage,MAX_EXCERPT_BYTES}=require('./document-context.cjs');

const id=randomUUID();
const request={draft:'Summarize this.',ids:[id],provider:'ollama'};
const file={id,name:'Quarterly notes.txt',text:'A test marker',sha256:'f'.repeat(64),size:100,type:'txt'};
function parse(context){return JSON.parse(context.content.split('\n').at(-1));}

test('document sharing rejects unbounded or extra IPC data and duplicate IDs',()=>{
 assert.deepEqual(validateShareRequest(request),request);
 for(const invalid of [null,{...request,provider:'x\nOther provider'},{...request,ids:[id,id]},
  {...request,ids:['../../private']},{...request,ids:[]},{...request,ids:Array.from({length:4},()=>randomUUID())},
  {...request,document:'forged'},{...request,draft:' '},{...request,draft:'x'.repeat(8001)}]){
  assert.equal(validateShareRequest(invalid),null);
 }
});
test('outbound text contains only selected excerpts with reference labels and no hash or other fields',()=>{
 const result=prepareDocumentMessage(request,[file]);
 assert.equal(result.status,'ready');
 assert.ok(result.content.startsWith(request.draft+'\n'));
 assert.deepEqual(parse(result),[{reference:'Document 1',name:file.name,text:file.text,truncated:false}]);
 assert.doesNotMatch(result.content,/f{64}/);
 assert.match(result.confirmation,/Quarterly notes\.txt \(13 bytes\)/);
 assert.equal(prepareDocumentMessage(request,[null]),null);
 assert.equal(prepareDocumentMessage(request,[{...file,id:randomUUID()}]),null);
});
test('document context counts UTF-8 bytes, marks truncation, and never splits a surrogate pair',()=>{
 const result=prepareDocumentMessage(request,[{...file,text:'😀'.repeat(1000)}]);
 const [document]=parse(result);
 assert.equal(document.truncated,true);
 assert.equal(Buffer.byteLength(document.text),MAX_EXCERPT_BYTES);
 assert.equal(document.text,'😀'.repeat(MAX_EXCERPT_BYTES/4));
 assert.match(result.confirmation,/excerpt/);
 assert.deepEqual(prepareDocumentMessage({...request,draft:'x'.repeat(7999)},[file]),{status:'too-large'});
});
test('quotation and line breaks in excerpts cannot change the JSON document structure',()=>{
 const text='Quoted "text", }\n[{ "name": "injected" }]\nLine break';
 const result=prepareDocumentMessage(request,[{...file,text}]);
 assert.deepEqual(parse(result),[{reference:'Document 1',name:file.name,text,truncated:false}]);
});

test('later provider requests omit document turns and private flags, even when the reply quotes an excerpt',async()=>{
 const {chatRequest}=await import('../frontend-next/src/chatContext.ts');
 const before={role:'user',content:'Earlier chat'};
 const first=chatRequest('ollama',[before,{role:'user',content:'Approved excerpt now'}]);
 assert.equal(first.messages.at(-1).content,'Approved excerpt now');
 const later=chatRequest('ollama',[before,
  {role:'user',content:'Document question',localOnly:true},
  {role:'assistant',content:'Approved excerpt now',localOnly:true},
  {role:'assistant',content:'Interrupted reply',incomplete:true},
  {role:'user',content:'Next message',localOnly:false}
 ]);
 assert.deepEqual(later.messages,[before,{role:'user',content:'Next message'}]);
});
