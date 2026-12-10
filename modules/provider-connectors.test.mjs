import test from 'node:test';
import assert from 'node:assert/strict';
import {configs,configured,listChatProviders} from '../lib/provider-config.mjs';
test('native connectors preserve scoped credential references and secure hosted endpoints',()=>{
 for(const [id,key] of Object.entries({anthropic:'ANTHROPIC_API_KEY',gemini:'GEMINI_API_KEY',deepseek:'DEEPSEEK_API_KEY',zai:'ZAI_API_KEY',moonshot:'MOONSHOT_API_KEY',qwen:'DASHSCOPE_API_KEY',openai:'OPENAI_API_KEY'})){
  const c=configs.find(c=>c.id===id);
  assert.equal(c.key,key);
  assert.equal(new URL(c.url).protocol,'https:');
  assert.equal(configured({},c),false);
  assert.equal(configured({[key]:'fixture'},c),true);
  assert.equal(configured({UNRELATED_API_KEY:'fixture'},c),false);
  assert.ok(!JSON.stringify(listChatProviders({[key]:'secret-fixture'})).includes('secret-fixture'));
 }
});
