/** Shared native OMH provider configuration and protocol adapters.
 * Credentials remain in the server environment; no OpenCode config is loaded.
 * Endpoint overrides are trusted host options, never request fields.
 */
const configs=[
 {id:'ollama',label:'Ollama (local)',modelKey:'OMH_OLLAMA_MODEL',url:'http://127.0.0.1:11434/v1/chat/completions'},
 {id:'openai',label:'OpenAI',key:'OPENAI_API_KEY',modelKey:'OMH_CHAT_OPENAI_MODEL',fallback:'gpt-4.1-mini',url:'https://api.openai.com/v1/chat/completions'},
 {id:'anthropic',label:'Anthropic',key:'ANTHROPIC_API_KEY',modelKey:'OMH_CHAT_ANTHROPIC_MODEL',fallback:'claude-haiku-4-5',url:'https://api.anthropic.com/v1/messages'},
 {id:'gemini',label:'Gemini',key:'GEMINI_API_KEY',modelKey:'OMH_CHAT_GEMINI_MODEL',fallback:'gemini-3.5-flash-lite',url:'https://generativelanguage.googleapis.com/v1beta/models/'},
 {id:'deepseek',label:'DeepSeek',key:'DEEPSEEK_API_KEY',modelKey:'OMH_CHAT_DEEPSEEK_MODEL',fallback:'deepseek-chat',url:'https://api.deepseek.com/chat/completions'},
 {id:'groq',label:'Groq',key:'GROQ_API_KEY',modelKey:'OMH_CHAT_GROQ_MODEL',fallback:'llama-3.3-70b-versatile',url:'https://api.groq.com/openai/v1/chat/completions'},
 {id:'together',label:'Together',key:'TOGETHER_API_KEY',modelKey:'OMH_CHAT_TOGETHER_MODEL',fallback:'meta-llama/Llama-3.3-70B-Instruct-Turbo',url:'https://api.together.xyz/v1/chat/completions'},
 {id:'openrouter',label:'OpenRouter',key:'OPENROUTER_API_KEY',modelKey:'OMH_CHAT_OPENROUTER_MODEL',fallback:'openai/gpt-4.1-mini',url:'https://openrouter.ai/api/v1/chat/completions'},
 {id:'zai',label:'GLM / Z.AI',key:'ZAI_API_KEY',modelKey:'OMH_CHAT_ZAI_MODEL',fallback:'glm-4.6',url:'https://api.z.ai/api/paas/v4/chat/completions'},
 {id:'moonshot',label:'Kimi / Moonshot',key:'MOONSHOT_API_KEY',modelKey:'OMH_CHAT_MOONSHOT_MODEL',fallback:'moonshot-v1-8k',url:'https://api.moonshot.ai/v1/chat/completions'},
 {id:'qwen',label:'Qwen',key:'DASHSCOPE_API_KEY',modelKey:'OMH_CHAT_QWEN_MODEL',fallback:'qwen-plus',url:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions'}
];

export function getProvider(id){return configs.find(c=>c.id===id);}
export function safeModel(env,config){
 const supplied=env[config.modelKey];
 return typeof supplied==='string' && !supplied.includes('://') && !supplied.includes('//') && /^[a-zA-Z0-9][a-zA-Z0-9._:\/-]{0,95}$/.test(supplied)?supplied:config.fallback;
}
export function configured(env,config){
 if(config.id==='ollama')return Boolean(safeModel(env,config));
 return typeof env[config.key]==='string' && env[config.key].length>0;
}
export function listChatProviders(env=process.env){
 return configs.map(c=>({id:c.id,label:c.label,model:safeModel(env,c)||'',available:configured(env,c)}));
}

export function makeRequest(c,key,model,messages,endpoints,stream,system){
 const url=endpoints?.[c.id]||c.url;
 if(c.id==='anthropic')return {url,headers:{'x-api-key':key,'anthropic-version':'2023-06-01'},body:{model,max_tokens:1024,messages,...(stream?{stream,system}:{})}};
 if(c.id==='gemini')return {url:url+encodeURIComponent(model)+(stream?':streamGenerateContent?alt=sse':':generateContent'),headers:{'x-goog-api-key':key},body:{...(stream?{systemInstruction:{parts:[{text:system}]}}:{}),contents:messages.map(m=>({role:m.role==='assistant'?'model':'user',parts:[{text:m.content}]})),generationConfig:{maxOutputTokens:1024}}};
 return {url,headers:c.id==='ollama'?{}:{Authorization:'Bearer '+key},body:{model,messages:stream?[{role:'system',content:system},...messages]:messages,max_tokens:1024,stream}};
}
export function extractText(c,result){
 if(c.id==='anthropic')return result?.content?.filter(x=>x?.type==='text').map(x=>x.text).join('\n');
 if(c.id==='gemini')return result?.candidates?.[0]?.content?.parts?.map(x=>x.text||'').join('\n');
 const text=result?.choices?.[0]?.message?.content;
 return typeof text==='string'?text:undefined;
}

