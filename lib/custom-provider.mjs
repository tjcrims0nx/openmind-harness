// Browser-direct OpenAI-compatible provider. No server proxy or automatic discovery.
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export function approvedOrigin(value) {
 if(typeof value!=='string'||value.length>300||!/^https:\/\/[a-z0-9.-]+\/?$/.test(value))throw Error('Custom providers require an exact public HTTPS origin.');
 const url=new URL(value);
 const host=url.hostname;
 const labels=host.split('.');
 if(labels.length<2||labels.some(label=>!LABEL.test(label))||!/^[a-z]{2,63}$/.test(labels.at(-1))||
    /(?:^|\.)(localhost|local|lan|internal|intranet|home|corp|arpa|onion|invalid|test|example)$/.test(host))throw Error('Custom providers require a public DNS hostname.');
 if(url.origin!==value.replace(/\/$/,'')||url.username||url.password||url.port)throw Error('Custom providers require an exact HTTPS origin.');
 return url.origin;
}

export function parseCustomOrigins(raw){
 if(raw===undefined||raw==='')return [];
 if(typeof raw!=='string'||raw.length>3000)throw Error('Invalid custom provider origin configuration.');
 const origins=raw.split(',').map(v=>approvedOrigin(v.trim()));
 if(origins.length>10||new Set(origins).size!==origins.length)throw Error('Invalid custom provider origin configuration.');
 return origins;
}

export function customEndpoint(raw,origins){
 if(typeof raw!=='string'||raw.length>500||!/^https:\/\/[a-z0-9.-]+(?:\/[a-zA-Z0-9_./-]*)?$/.test(raw))throw Error('Enter a public HTTPS API URL without credentials, query or fragments.');
 const url=new URL(raw);
 const origin=approvedOrigin(url.origin);
 if(!Array.isArray(origins)||!origins.includes(origin))throw Error('This API origin requires host approval.');
 if(/(?:^|\/)\.{1,2}(?:\/|$)/.test(raw.slice(origin.length))||url.pathname.includes('//'))throw Error('Enter a canonical API path.');
 let path=url.pathname.replace(/\/$/,'');
 if(!path)path='/v1';
 if(!path.endsWith('/chat/completions'))path+='/chat/completions';
 return origin+path;
}

// Fixed standard Anthropic Messages adapter. More models require an explicit code review.
export const ANTHROPIC_ENDPOINT='https://api.anthropic.com/v1/messages';
export const ANTHROPIC_PROVIDER='custom-anthropic-messages';
export const ANTHROPIC_MODELS=Object.freeze(['claude-haiku-4-5','claude-sonnet-4-6','claude-opus-4-6']);
export function anthropicEndpoint(raw){
 const base='https://api.anthropic.com';
 if(typeof raw!=='string'||![base,base+'/',base+'/v1',base+'/v1/',ANTHROPIC_ENDPOINT,ANTHROPIC_ENDPOINT+'/'].includes(raw))
  throw Error('Anthropic Messages requires the official HTTPS API endpoint.');
 return ANTHROPIC_ENDPOINT;
}
export const validAnthropicModel=value=>ANTHROPIC_MODELS.includes(value);

export const validCustomModel=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
export const validBearer=value=>typeof value==='string'&&/^[!-~]{8,512}$/.test(value);

export async function sendCustomChat(config,messages,origins,signal,fetcher=fetch){
 const endpoint=customEndpoint(config.endpoint,origins);
 if(endpoint!==config.endpoint||!validCustomModel(config.model)||!validBearer(config.key))
  throw Error('Check your custom endpoint, model and Bearer key in Settings.');
 if(!Array.isArray(messages)||messages.length<1||messages.length>16||
    messages[0]?.role!=='user'||messages.at(-1)?.role!=='user'||
    messages.some(m=>!m||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>8000||m.attachments)||
    messages.reduce((n,m)=>n+m.content.length,0)>18000)throw Error('Custom providers currently support text chat only.');
 // AbortController works in older WebKit as well; avoid depending on AbortSignal.any/timeout.
 if(signal.aborted)throw Error('Reply stopped.');
 const requestController=new AbortController(),requestSignal=requestController.signal;
 const forwardAbort=()=>requestController.abort();
 signal.addEventListener('abort',forwardAbort,{once:true});
 const timeout=setTimeout(forwardAbort,60000);
 try{
 const init={
  method:'POST',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',
  referrerPolicy:'no-referrer',signal:requestSignal,
  headers:{'Content-Type':'application/json','Accept':'application/json','Authorization':'Bearer '+config.key},
  body:JSON.stringify({model:config.model,messages:messages.map(({role,content})=>({role,content})),stream:false,max_tokens:1024})
 };
 let response;
 try{response=await fetcher(endpoint,init);}catch{
  if(signal.aborted)throw Error('Reply stopped.');
  if(requestSignal.aborted)throw Error('Custom provider timed out. Check the provider and retry.');
  throw Error('Custom provider connection failed. Check HTTPS and whether its API permits cross-origin browser requests (CORS).');
 }
 if(!response.ok){void response.body?.cancel().catch(()=>{});throw Error('Custom provider request failed (HTTP '+response.status+'). Check endpoint, model, key and provider limits.');}
 if(!response.body||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){
  void response.body?.cancel().catch(()=>{});throw Error('Custom provider returned an unsupported response.');
 }
 const reader=response.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});
 let size=0,body='';
 try{
  while(true){
   const {value,done}=await reader.read();
   if(done)break;
   size+=value.byteLength;
   if(size>262144)throw Error('Response too large');
   body+=decoder.decode(value,{stream:true});
  }
  const data=JSON.parse(body+decoder.decode());
  const text=data?.choices?.[0]?.message?.content;
  if(typeof text!=='string'||!text.trim()||text.length>20000)throw Error('Invalid response');
  return {text,model:config.model};
 }catch{
  if(signal.aborted)throw Error('Reply stopped.');
  if(requestSignal.aborted)throw Error('Custom provider timed out. Check the provider and retry.');
  throw Error('Custom provider returned an invalid, incomplete or oversized answer.');
 }finally{
  // Do not wait for a remote peer to finish an oversized or malformed response.
  void reader.cancel().catch(()=>{});reader.releaseLock();
 }
 }finally{
  clearTimeout(timeout);signal.removeEventListener('abort',forwardAbort);
 }
}
