import {limits,type LocalFile} from './chatFiles';
export type ChatMessage = {role:'user'|'assistant'; content:string;attachments?:LocalFile[]};

// The dashboard API bounds both message characters and the encoded JSON body.
export function chatRequest(provider:string, transcript:ChatMessage[],model?:string) {
 const maxMessage = 8000;
 const omission = '\n[… middle omitted …]\n';
 const messages = transcript.slice(-16).map(message=>{
  if(message.role!=='assistant' || message.content.length<=maxMessage) return message;
  const half=Math.floor((maxMessage-omission.length)/2);
  const first=message.content.slice(0,half).replace(/[\uD800-\uDBFF]$/,'');
  const last=message.content.slice(-half).replace(/^[\uDC00-\uDFFF]/,'');
  return {role:message.role,content:first+omission+last};
 });
 const encoder=new TextEncoder();
 while(messages.length){
  const files=messages.flatMap(m=>m.attachments??[]);
  const body={provider,...(model!==undefined?{model}:{}),messages:messages.map(({role,content,attachments})=>({
   role,content,...(attachments?.length?{attachments:attachments.map(({name,type,data})=>({name,type,data}))}:{})
  }))};
  if(messages[0].role==='user' &&
     messages.reduce((size,m)=>size+m.content.length,0)<=18000 &&
     files.length<=limits.files && files.reduce((n,f)=>n+f.size,0)<=limits.bytes &&
     encoder.encode(JSON.stringify(body)).length<=(files.length?limits.requestBytes:22000)) return body;
  if(messages.length===1) break;
  messages.shift();
 }
 throw Error('This message is too large to send. Shorten it and try again.');
}
