import assert from 'node:assert/strict';
import test from 'node:test';
import {configs,safeModel,listChatProviders} from '../lib/provider-config.mjs';
const gemini=configs.find(c=>c.id==='gemini');
test('native Gemini defaults to responsive Flash Lite',()=>{
 assert.equal(safeModel({},gemini),'gemini-3.5-flash-lite');
 assert.equal(safeModel({OMH_CHAT_GEMINI_MODEL:'gemini-3.8-flash'},gemini),'gemini-3.8-flash');
});
test('native model selection is explicit and provider scoped',()=>{
 const env={OMH_CHAT_GEMINI_MODEL:'gemini-3.8-flash',OMH_CHAT_OPENAI_MODEL:'gpt-4.1-mini'};
 assert.equal(listChatProviders(env).find(c=>c.id==='gemini').model,'gemini-3.8-flash');
 assert.equal(safeModel({OMH_CHAT_OPENAI_MODEL:'other'},gemini),gemini.fallback);
});
test('missing Gemini credentials do not trigger automatic provider selection',()=>{
 const providers=listChatProviders({OPENAI_API_KEY:'fixture'});
 assert.equal(providers.find(c=>c.id==='gemini').available,false);
 assert.equal(providers.find(c=>c.id==='gemini').model,gemini.fallback);
});
