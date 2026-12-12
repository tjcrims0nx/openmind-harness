import {useEffect,useRef,useState} from 'react';

export type LocalFile={id:string;name:string;size:number;type:string};
export type LibraryResult={status:string;files?:LocalFile[];file?:LocalFile&{text?:string}};
export type AttachmentAPI={
 pick:()=>Promise<{status:string;files?:LocalFile[]}>;
 remove:(id:string)=>Promise<boolean>;
 clear:()=>Promise<boolean>;
 save:(id:string)=>Promise<LibraryResult>;
 listSaved:()=>Promise<LibraryResult>;
 searchSaved:(query:string)=>Promise<LibraryResult>;
 previewSaved:(id:string)=>Promise<LibraryResult>;
 removeSaved:(id:string)=>Promise<LibraryResult>;
 approveSend:(request:{ids:string[];draft:string;provider:string})=>Promise<{status:string;content?:string}>;
};
export function libraryMessage(status:string){
 switch(status){
  case 'storage-unavailable':return 'Secure storage is unavailable. Nothing was saved in plaintext.';
  case 'unreadable':return 'This file could not be read. It may be damaged, protected, or exceed the extraction limits.';
  case 'no-text':return 'No text was found. Scanned PDFs need OCR, which is not available yet.';
  case 'busy':return 'A file is already being processed.';
  case 'too-large':return 'The message and excerpts are too long. Shorten the message or remove an attachment.';
  case 'missing':return 'A selected file is no longer in the library. Remove it and try again.';
  default:return 'The file library is unavailable. Existing files have not been changed.';
 }
}
export function FileLibrary({api,onAttach,attachedIds,canAttach,sourceId}:{api:AttachmentAPI;onAttach:(file:LocalFile)=>void;attachedIds:ReadonlySet<string>;canAttach:boolean;sourceId?:string}){
 const [items,setItems]=useState<LocalFile[]>([]);
 const previewText=useRef<HTMLPreElement>(null);
 const [searchText,setSearchText]=useState('');
 const [matches,setMatches]=useState<LocalFile[]|null>(null);
 const [preview,setPreview]=useState<LibraryResult['file']>();
 const [confirm,setConfirm]=useState<LocalFile|null>(null);
 const [notice,setNotice]=useState('');
 const [pending,setPending]=useState(false);
 useEffect(()=>{
  let active=true;
  void api.listSaved().then(result=>{
   if(!active)return;
   if(result.status==='ok')setItems(result.files??[]);
   else setNotice(libraryMessage(result.status));
  },()=>{if(active)setNotice(libraryMessage('unavailable'));});
  return ()=>{active=false;};
 },[api]);
 useEffect(()=>{
  if(!sourceId)return;
  let active=true;
  void api.previewSaved(sourceId).then(result=>{
   if(!active)return;
   if(result.status==='ok'&&result.file)setPreview(result.file);
   else setNotice(result.status==='ok'?'This source is no longer in your File Library.':libraryMessage(result.status));
  },()=>{if(active)setNotice(libraryMessage('unavailable'));});
  return ()=>{active=false;};
 },[api,sourceId]);
 useEffect(()=>{if(sourceId&&preview?.id===sourceId)previewText.current?.focus();},[sourceId,preview]);
 async function search(){
  if(!searchText.trim()||pending)return;
  setPending(true);setNotice('');
  try{
   const result=await api.searchSaved(searchText.trim());
   if(result.status==='ok')setMatches(result.files??[]);
   else setNotice(libraryMessage(result.status));
  }catch{setNotice(libraryMessage('unavailable'));}
  finally{setPending(false);}
 }
 async function show(id:string){
  setPending(true);setNotice('');
  try{
   const result=await api.previewSaved(id);
   if(result.status==='ok'&&result.file)setPreview(result.file);
   else setNotice(libraryMessage(result.status));
  }catch{setNotice(libraryMessage('unavailable'));}
  finally{setPending(false);}
 }
 async function remove(id:string){
  setPending(true);setNotice('');
  try{
   const result=await api.removeSaved(id);
   if(result.status==='ok'){
    setItems(items=>items.filter(item=>item.id!==id));
    setMatches(files=>files?.filter(item=>item.id!==id)??null);
    setPreview(file=>file?.id===id?undefined:file);
    setConfirm(null);
   }else setNotice(libraryMessage(result.status));
  }catch{setNotice(libraryMessage('unavailable'));}
  finally{setPending(false);}
 }
 const visible=matches??items;
 return <section className="native-file-library" aria-label="File Library">
  <h2>File Library</h2>
  <p>Saved text is encrypted on this device and separate from saved chats. Attaching it to a message asks for approval before any excerpt is shared.</p>
  {notice&&<p role="alert">{notice}</p>}
  <form aria-label="Search saved documents" onSubmit={event=>{event.preventDefault();void search();}}>
   <label htmlFor="file-library-search">Search saved files</label>{' '}
   <input id="file-library-search" type="search" value={searchText} disabled={pending} maxLength={120}
    onChange={event=>{setSearchText(event.target.value);setMatches(null);}} placeholder="Name or extracted text"/>
   <button type="submit" disabled={pending||!searchText.trim()}>Search</button>
  </form>
  <p role="status">{matches!==null?(matches.length?matches.length+' matching files':'No matching files.'):''}</p>
  {!visible.length?(matches===null?<p>No saved files.</p>:null):<ul>{visible.map(item=><li key={item.id}>
   <bdi>{item.name}</bdi>
   <button type="button" disabled={pending} onClick={()=>void show(item.id)}>Preview</button>
   <button type="button" disabled={pending||!canAttach||attachedIds.has(item.id)} onClick={()=>onAttach(item)} aria-label={`Attach ${item.name} to chat`}>{attachedIds.has(item.id)?'Attached':'Attach to chat'}</button>
   <button type="button" disabled={pending} onClick={()=>setConfirm(item)} aria-label={`Remove ${item.name} from library`}>Remove</button>
  </li>)}</ul>}
  {confirm&&<div role="group" aria-label="Confirm file removal">
   <p>Remove the saved text for <bdi>{confirm.name}</bdi>? The original file will not be deleted.</p>
   <button type="button" disabled={pending} onClick={()=>void remove(confirm.id)}>Remove saved text</button>{' '}
   <button type="button" disabled={pending} onClick={()=>setConfirm(null)}>Keep file</button>
  </div>}
  {preview&&<section aria-label="Extracted text">
   <h3><bdi>{preview.name}</bdi></h3>
   <pre ref={previewText} tabIndex={0}>{preview.text}</pre>
   <button type="button" onClick={()=>setPreview(undefined)}>Close preview</button>
  </section>}
 </section>;
}
