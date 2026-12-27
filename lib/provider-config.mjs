/** Shared server-side provider configuration; never accepts client endpoint or credential overrides. */
export const configs=Object.freeze([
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
].map(config=>Object.freeze(config)));
export function validModelId(id){
 return typeof id==='string' && id.length>0 && id.length<=96 && /^[a-zA-Z0-9]/.test(id) &&
  !/[^a-zA-Z0-9._:/-]/.test(id) && id.split('/').every(part=>part && part!=='.' && part!=='..');
}
export function safeModel(env,config){
 const supplied=env[config.modelKey];
 // An invalid explicit selection is a configuration error, not permission to bill another model.
 return supplied===undefined?config.fallback:validModelId(supplied)?supplied:undefined;
}
export function configured(env,config){
 if(!safeModel(env,config))return false;
 return config.id==='ollama'||(typeof env[config.key]==='string' && env[config.key].length>0);
}
export function listChatProviders(env=process.env){
 return configs.map(c=>({id:c.id,label:c.label,model:safeModel(env,c)||'',available:configured(env,c)}));
}
