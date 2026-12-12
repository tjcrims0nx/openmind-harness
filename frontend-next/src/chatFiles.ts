import limits from '../../lib/chat-file-limits.json';
export {limits};
export type Attachment={name:string;type:string;data:string};
export type LocalFile=Attachment & {original:File;size:number};
export const pictures='image/jpeg,image/png,image/webp,image/gif';
export const textExtension=/\.(txt|md|markdown|csv|tsv|jsonl?|ya?ml|toml|xml|html?|css|log|ini|sql|sh|py|rb|go|rs|java|kt|swift|[cm]?[jt]sx?|c|cpp|h|hpp|r|ipynb)$/i;

export function imageType(bytes:Uint8Array){
 const head=Array.from(bytes.subarray(0,12),x=>x.toString(16).padStart(2,'0')).join('');
 if(head.startsWith('89504e470d0a1a0a'))return 'image/png';
 if(head.startsWith('ffd8ff'))return 'image/jpeg';
 if(head.startsWith('474946383761')||head.startsWith('474946383961'))return 'image/gif';
 if(head.startsWith('52494646')&&head.endsWith('57454250'))return 'image/webp';
 return '';
}

export async function prepareFile(file:File):Promise<LocalFile>{
 if(!file.size||file.size>limits.bytes)throw Error('Choose a nonempty file up to 8 MiB.');
 if(!file.name.trim()||file.name.length>255||/[\x00-\x1f\x7f/\\]/.test(file.name))throw Error('Rename this file before attaching it.');
 let blob:Blob=file;
 let type=imageType(new Uint8Array(await file.slice(0,12).arrayBuffer()));
 if(!type){
  if((await file.slice(0,5).text())==='%PDF-')type='application/pdf';
  else{
   if(/\.(docx|xlsx|pptx)$/i.test(file.name)){
    const {officeText}=await import('./inspectArchive');
    blob=new Blob([await officeText(file)]);
   }else if(!textExtension.test(file.name)&&!file.type.startsWith('text/')){
    throw Error('Choose an image (JPEG, PNG, GIF or WebP), PDF, Office document, text file or ZIP.');
   }
   if(blob.size>limits.textBytes)throw Error('The extracted text exceeds 256 KiB. Select a smaller file.');
   let text:string;
   try{text=new TextDecoder('utf-8',{fatal:true}).decode(await blob.arrayBuffer());}catch{throw Error('Save this text file as UTF-8.');}
   if(!text.trim()||text.includes('\0'))throw Error('The file has no readable text.');
   type='text/plain';
  }
 }
 const data=await new Promise<string>((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(String(reader.result).split(',')[1]);
  reader.onerror=()=>reject(Error('Could not read the selected file.'));
  reader.readAsDataURL(blob);
 });
 return {name:file.name,type,data,original:file,size:blob.size};
}
