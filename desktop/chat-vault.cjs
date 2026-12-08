'use strict';
// Main-process-only envelope primitive. Does not enable persistence, perform IO,
// or access the renderer. The caller must protect the random key in an OS key store.
const {randomBytes,createCipheriv,createDecipheriv}=require('node:crypto');
const MAX_PLAIN=4*1024*1024;
const MAX_ENVELOPE=6*1024*1024;
function snapshot(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).sort().join(',')!=='draft,history,providerId'||
    typeof value.draft!=='string'||value.draft.length>8000||
    typeof value.providerId!=='string'||value.providerId.length>128||
    !Array.isArray(value.history)||value.history.length>256)throw Error('Invalid chat checkpoint');
 let length=value.draft.length;
 const history=value.history.map(m=>{
  if(!m||typeof m!=='object'||Array.isArray(m)||
     Object.keys(m).some(k=>!['role','content','incomplete'].includes(k))||
     !['user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length>128000||
     (m.incomplete!==undefined&&typeof m.incomplete!=='boolean'))throw Error('Invalid chat message');
  length+=m.content.length;
  if(length>1000000)throw Error('Chat checkpoint too large');
  return {role:m.role,content:m.content,...(m.incomplete?{incomplete:true}:{})};
 });
 return {providerId:value.providerId,draft:value.draft,history};
}
function context(key,scope){
 if(!Buffer.isBuffer(key)||key.length!==32)throw Error('Invalid vault key');
 if(typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope))throw Error('Invalid trusted profile scope');
 return Buffer.from('omh.desktop.chat.v1:'+scope,'ascii');
}
function decode(value,max,exact){
 if(typeof value!=='string'||value.length>Math.ceil(max/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('Invalid vault encoding');
 const b=Buffer.from(value,'base64');
 if(b.toString('base64')!==value||b.length>max||(exact!==undefined&&b.length!==exact))throw Error('Invalid vault encoding');
 return b;
}
function sealCheckpoint(value,key,scope){
 const aad=context(key,scope);
 const plain=Buffer.from(JSON.stringify(snapshot(value)),'utf8');
 if(plain.length>MAX_PLAIN){plain.fill(0);throw Error('Chat checkpoint too large');}
 try{
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:16});
  cipher.setAAD(aad);
  const body=Buffer.concat([cipher.update(plain),cipher.final()]);
  return Buffer.from(JSON.stringify({v:1,nonce:nonce.toString('base64'),tag:cipher.getAuthTag().toString('base64'),body:body.toString('base64')}),'utf8');
 }finally{plain.fill(0);}
}
function openCheckpoint(encoded,key,scope){
 const aad=context(key,scope);
 if(!Buffer.isBuffer(encoded)||encoded.length===0||encoded.length>MAX_ENVELOPE)throw Error('Invalid vault envelope size');
 let plain,partial;
 try{
  const e=JSON.parse(encoded.toString('utf8'));
  if(!e||Object.keys(e).sort().join(',')!=='body,nonce,tag,v'||e.v!==1)throw Error('Unsupported vault envelope');
  const nonce=decode(e.nonce,12,12),tag=decode(e.tag,16,16),body=decode(e.body,MAX_PLAIN);
  const decipher=createDecipheriv('aes-256-gcm',key,nonce,{authTagLength:16});
  decipher.setAAD(aad);decipher.setAuthTag(tag);
  partial=decipher.update(body);
  plain=Buffer.concat([partial,decipher.final()]);
  return snapshot(JSON.parse(plain.toString('utf8')));
 }catch{throw Error('Chat vault authentication or validation failed');}
 finally{if(partial)partial.fill(0);if(plain)plain.fill(0);}
}
// Electron safeStorage backend selection is evaluated after app readiness.
// Unknown/unavailable/basic_text backends are not secure persistence options.
function secureBackend(platform,available,backend){
 return available===true&&(platform==='win32'||(platform==='linux'&&
  ['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(backend)));
}
module.exports={sealCheckpoint,openCheckpoint,secureBackend};
