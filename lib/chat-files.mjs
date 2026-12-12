import limits from './chat-file-limits.json' with {type:'json'};
export {limits};

function matchesType(bytes,type){
 switch(type){
  case 'text/plain':
   try{return !new TextDecoder('utf-8',{fatal:true}).decode(bytes).includes('\0');}catch{return false;}
  case 'application/pdf': return bytes.subarray(0,5).toString()==='%PDF-';
  case 'image/png': return bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a';
  case 'image/jpeg': return bytes.subarray(0,3).toString('hex')==='ffd8ff';
  case 'image/gif': return ['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString());
  case 'image/webp': return bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP';
  default: return false;
 }
}

export function validFiles(files,budget){
 if(!Array.isArray(files)||!files.length||files.length>limits.files-budget.count)return false;
 for(const file of files){
  if(!file||Object.keys(file).sort().join(',')!=='data,name,type'||typeof file.name!=='string'||!file.name.trim()||
    file.name.length>255||/[\x00-\x1f\x7f/\\]/.test(file.name)||typeof file.data!=='string'||!file.data.length||
    file.data.length>4*Math.ceil((limits.bytes-budget.size)/3)||file.data.length%4!==0)return false;
  const bytes=Buffer.from(file.data,'base64');
  budget.size+=bytes.length; budget.count++;
  if(budget.size>limits.bytes||bytes.toString('base64')!==file.data||
     (file.type==='text/plain'&&bytes.length>limits.textBytes)||!matchesType(bytes,file.type))return false;
 }
 return true;
}

export function fileMessage(message,format){
 const files=message.attachments;
 if(!files)return message;
 const parts=[];
 const textPart=text=>format==='gemini'?{text}:{type:'text',text};
 if(message.content.trim())parts.push(textPart(message.content));
 for(const {name,type,data} of files){
  if(type==='text/plain'){
   parts.push(textPart('File: '+name+'\n'+Buffer.from(data,'base64').toString('utf8')));
   continue;
  }
  parts.push(textPart('File: '+name));
  if(format==='gemini')parts.push({inlineData:{mimeType:type,data}});
  else if(format==='anthropic')parts.push({type:type==='application/pdf'?'document':'image',source:{type:'base64',media_type:type,data}});
  else if(type==='application/pdf')parts.push({type:'file',file:{filename:name,file_data:'data:'+type+';base64,'+data}});
  else parts.push({type:'image_url',image_url:{url:'data:'+type+';base64,'+data}});
 }
 // Text-only models also accept attachments through their ordinary string input.
 if(format==='openai'&&files.every(file=>file.type==='text/plain'))return {role:message.role,content:parts.map(part=>part.text).join('\n\n')};
 return {role:message.role,content:parts};
}
