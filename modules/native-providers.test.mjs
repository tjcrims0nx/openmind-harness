import test from 'node:test';
import assert from 'node:assert/strict';
import {getProvider,listChatProviders,safeModel,configured,makeRequest,extractText} from '../lib/native-providers.mjs';

test('native provider configuration is independent of OpenCode and keeps keys out of public metadata',()=>{
 const env={OPENAI_API_KEY:'private-openai',GEMINI_API_KEY:'private-gemini',OMH_CHAT_OPENAI_MODEL:'gpt-test',OMH_OLLAMA_MODEL:'local-test'};
 const result=listChatProviders(env);
 assert.equal(result.length,11);
 assert.equal(result.find(p=>p.id==='openai').model,'gpt-test');
 assert.equal(result.find(p=>p.id==='gemini').model,'gemini-3.5-flash-lite');
 assert.equal(result.find(p=>p.id==='ollama').available,true);
 assert.equal(result.find(p=>p.id==='anthropic').available,false);
 assert.doesNotMatch(JSON.stringify(result),/private-/);
 assert.equal(getProvider('custom'),undefined);
});
test('native adapters use fixed protocols and only the selected credential',()=>{
 const messages=[{role:'user',content:'test'}];
 const env={ANTHROPIC_API_KEY:'private-anthropic',GEMINI_API_KEY:'private-gemini',OPENAI_API_KEY:'private-openai'};
 for(const [id,url,header,key] of [
  ['openai','https://api.openai.com/v1/chat/completions','Authorization','Bearer private-openai'],
  ['anthropic','https://api.anthropic.com/v1/messages','x-api-key','private-anthropic'],
  ['gemini','https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent','x-goog-api-key','private-gemini']
 ]){
  const c=getProvider(id);
  assert.equal(configured(env,c),true);
  const request=makeRequest(c,env[c.key],safeModel(env,c),messages,undefined,false,'system');
  assert.equal(request.url,url);
  assert.equal(request.headers[header],key);
  assert.equal(Object.values(request.headers).filter(v=>v.includes('private-')).length,1);
 }
 assert.equal(safeModel({OMH_CHAT_OPENAI_MODEL:'https://bad.invalid'},getProvider('openai')),'gpt-4.1-mini');
 assert.equal(extractText(getProvider('openai'),{choices:[{message:{content:'ok'}}]}),'ok');
 assert.equal(extractText(getProvider('anthropic'),{content:[{type:'text',text:'ok'}]}),'ok');
 assert.equal(extractText(getProvider('gemini'),{candidates:[{content:{parts:[{text:'ok'}]}}]}),'ok');
});

test('model IDs reject URL-shaped values but preserve provider namespaces and tags',()=>{
 const c=getProvider('openai');
 for(const value of ['https://bad.invalid','HTTP://bad.invalid','file:///tmp/model','provider//model','//bad.invalid','model name','model?query=1']){
  assert.equal(safeModel({OMH_CHAT_OPENAI_MODEL:value},c),c.fallback,value);
 }
 for(const value of ['gpt-4.1-mini','openai/gpt-4.1-mini','org/model:free','llama3.2:latest','meta-llama/Llama-3.3-70B-Instruct-Turbo']){
  assert.equal(safeModel({OMH_CHAT_OPENAI_MODEL:value},c),value);
 }
});
