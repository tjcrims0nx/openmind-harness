import test from 'node:test';
import assert from 'node:assert/strict';
import {configs,configured,safeModel,listChatProviders} from '../lib/provider-config.mjs';
import {listChatProviders as chatProviders} from '../lib/omh-chat.mjs';

test('native provider catalog is shared and immutable',()=>{
 assert.equal(chatProviders,listChatProviders);
 assert.equal(configs.length,11);
 assert.equal(new Set(configs.map(c=>c.id)).size,11);
 assert.ok(Object.isFrozen(configs));
 for(const config of configs)assert.ok(Object.isFrozen(config));
});
test('provider metadata exposes no secrets or endpoints',()=>{
 const env={OPENAI_API_KEY:'private-test-value',OMH_CHAT_OPENAI_MODEL:'custom-model',OMH_OLLAMA_MODEL:'local-model'};
 const result=listChatProviders(env);
 assert.deepEqual(result.find(c=>c.id==='openai'),{id:'openai',label:'OpenAI',model:'custom-model',available:true});
 assert.equal(result.find(c=>c.id==='ollama').available,true);
 assert.equal(result.find(c=>c.id==='gemini').available,false);
 for(const c of result)assert.deepEqual(Object.keys(c).sort(),['available','id','label','model']);
 assert.ok(!JSON.stringify(result).includes(env.OPENAI_API_KEY));
});
test('model configuration rejects URL injection and keeps existing fallback',()=>{
 const c=configs.find(c=>c.id==='gemini');
 assert.equal(safeModel({OMH_CHAT_GEMINI_MODEL:'https://evil.invalid/?x'},c),c.fallback);
 assert.equal(configured({},c),false);
 assert.equal(configured({GEMINI_API_KEY:''},c),false);
 assert.equal(configured({GEMINI_API_KEY:'test'},c),true);
 assert.equal(configured({},configs.find(c=>c.id==='ollama')),false);
});
