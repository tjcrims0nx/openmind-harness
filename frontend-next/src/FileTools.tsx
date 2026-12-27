import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {Entry,FileEntry} from '@zip.js/zip.js';
import {limits,prepareFile,pictures,type LocalFile} from './chatFiles';
import {archiveBase,archivePlan,selectionFits} from './zipChoice';
import './files.css';

export function downloadFile(blob:Blob,name:string){
 const href=URL.createObjectURL(blob);
 const link=document.createElement('a');
 link.href=href;link.download=name;link.click();
 setTimeout(()=>URL.revokeObjectURL(href),30000);
}
function Thumbnail({file}:{file:File}){
 const [url,setUrl]=useState('');
 useEffect(()=>{const u=URL.createObjectURL(file);setUrl(u);return ()=>URL.revokeObjectURL(u);},[file]);
 return url?<img src={url} alt=""/>:null;
}
export function FileChips({files,remove,analyze,canAnalyze,locked=false}:{files:LocalFile[];locked?:boolean;remove?:(index:number)=>void;analyze?:(file:LocalFile)=>void;canAnalyze?:(file:LocalFile)=>boolean}){
 return <ul className="file-chips" aria-label={remove?'Ready to send':'Sent files'}>{files.map((f,i)=>
  <li key={i}>{f.type.startsWith('image/')&&<Thumbnail file={f.original}/>}
   <button type="button" title={'Download '+f.name} onClick={()=>downloadFile(f.original,f.name)}>{f.name}</button>
   {analyze&&canAnalyze?.(f)&&<button type="button" disabled={locked} aria-label={'Analyze locally: '+f.name} onClick={()=>analyze(f)}>Analyze locally</button>}
   {remove&&<button type="button" disabled={locked} aria-label={'Remove '+f.name} onClick={()=>remove(i)}>×</button>}
  </li>)}</ul>;
}
type ArchiveChoice={serial:number;file:File;entries:Entry[];plan:ReturnType<typeof archivePlan>;finish:(chosen:number[]|null)=>void};
function ZipDialog({choice}:{choice:ArchiveChoice}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [selected,setSelected]=useState<number[]>([]);
 const {remainingSlots,remainingBytes,labels,canList}=choice.plan;
 const usedBytes=selected.reduce((n,i)=>n+choice.entries[i].uncompressedSize,0);
 useEffect(()=>{dialog.current?.showModal();},[]);
 return <dialog ref={dialog} className="file-dialog" aria-label="Inspect ZIP" onCancel={e=>{e.preventDefault();choice.finish(null);}}>
  <h2>{choice.file.name}</h2><p>{choice.entries.length} archive entries. Attach the file list or choose individual files.</p>
  <p role="status">{remainingSlots-selected.length} attachment slots and {(remainingBytes-usedBytes).toLocaleString()} bytes remaining.</p>
  <div className="zip-entries">{choice.entries.map((entry,i)=>{
   const checked=selected.includes(i);
   const disabled=!selectionFits(choice.plan,choice.entries,selected,i);
   return <label key={i}><input type="checkbox" disabled={disabled} checked={checked}
    onChange={e=>setSelected(e.target.checked?[...selected,i]:selected.filter(n=>n!==i))}/><span>{entry.filename}</span>
    {labels[i]&&labels[i]!==archiveBase(entry)&&<small>Attaches as {labels[i]}</small>}
    <small>{entry.encrypted?'Locked':entry.directory?'Folder':Math.ceil(entry.uncompressedSize/1024)+' KiB'}</small></label>;
  })}</div>
  <footer><button type="button" onClick={()=>choice.finish(null)}>Cancel</button>
  <button type="button" disabled={!canList} onClick={()=>choice.finish([])}>Attach file list</button>
  <button type="button" disabled={!selected.length} onClick={()=>choice.finish(selected)}>Attach selected</button></footer>
 </dialog>;
}
function Camera({close,add}:{close:()=>void;add:(f:File)=>void}){
 const dialog=useRef<HTMLDialogElement>(null),video=useRef<HTMLVideoElement>(null);
 const [ready,setReady]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  dialog.current?.showModal();let closed=false;let stream:MediaStream|undefined;
  async function open(){
   try{
    if(!navigator.mediaDevices?.getUserMedia)throw Error();
    stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'}}});
    if(closed){for(const t of stream.getTracks())t.stop();return;}
    if(video.current){video.current.srcObject=stream;await video.current.play();}
   }catch{if(!closed)setError('Camera unavailable. Check camera access or choose Photos.');}
  }
  void open();return ()=>{closed=true;stream?.getTracks().forEach(t=>t.stop());};
 },[]);
 function capture(){
  const v=video.current;if(!v?.videoWidth)return;
  const canvas=document.createElement('canvas');const scale=Math.min(1,1920/v.videoWidth,1920/v.videoHeight);
  canvas.width=Math.round(v.videoWidth*scale);canvas.height=Math.round(v.videoHeight*scale);
  canvas.getContext('2d')?.drawImage(v,0,0,canvas.width,canvas.height);
  canvas.toBlob(blob=>{if(blob&&v.isConnected)add(new File([blob],'camera-photo.jpg',{type:'image/jpeg'}));},'image/jpeg',0.88);
 }
 return <dialog ref={dialog} className="file-dialog" aria-label="Camera" onCancel={e=>{e.preventDefault();close();}}>
  <h2>Camera</h2><video ref={video} muted playsInline onLoadedData={()=>setReady(true)}/>
  {error&&<p role="alert">{error}</p>}<footer><button type="button" onClick={close}>Cancel</button>
  <button type="button" disabled={!ready} onClick={capture}>Take photo</button></footer>
 </dialog>;
}
const icons={Camera:'M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',Photos:'M3 4h18v16H3z M3 17l6-6 4 4 3-3 5 5 M16 8h.01',Files:'M8 13l7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9 M6 14l8-8'};
type Props={files:LocalFile[];onFiles:(files:LocalFile[])=>void;disabled:boolean;onLoading:(v:boolean)=>void;onError:(v:string)=>void};
export function FileTools({files,onFiles,disabled,onLoading,onError}:Props){
 const button=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null);
 const photo=useRef<HTMLInputElement>(null),camera=useRef<HTMLInputElement>(null),picker=useRef<HTMLInputElement>(null);
 const [open,setOpen]=useState(false),[capture,setCapture]=useState(false),[choice,setChoice]=useState<ArchiveChoice|null>(null);
 const archiveSerial=useRef(0);
 const active=useRef(true),reading=useRef(false),cancelZip=useRef<(()=>void)|null>(null);
 useEffect(()=>{active.current=true;return ()=>{active.current=false;cancelZip.current?.();onLoading(false);};},[onLoading]);
 async function pick(list:File[]){
  if(disabled||reading.current||!list.length)return;
  reading.current=true;onLoading(true);onError('');
  try{
   if(list.length+files.length>limits.files)throw Error('Choose up to eight files per message.');
   const next=files.slice();
   async function add(file:File){
    if(next.length>=limits.files)throw Error('Choose up to eight files per message.');
    const item=await prepareFile(file);next.push(item);
    if(next.reduce((n,f)=>n+Math.max(f.original.size,f.size),0)>limits.bytes)throw Error('Attachments exceed 8 MiB per message.');
   }
   for(const [position,file] of list.entries()){
    if(!active.current)return;
    if(!/\.zip$/i.test(file.name)){await add(file);continue;}
    const {inspectArchive,entryBlob}=await import('./inspectArchive');
    const archive=await inspectArchive(file);
    try{
     if(!active.current)return;
     const plan=archivePlan(archive.entries,file,next,list.slice(position+1));
     const chosen=await new Promise<number[]|null>(resolve=>{
      cancelZip.current=()=>resolve(null);
      setChoice({serial:++archiveSerial.current,file,entries:archive.entries,plan,finish:resolve});
     });
     cancelZip.current=null;if(!active.current)return;setChoice(null);
     if(chosen===null)continue;
     if(!chosen.length){
      if(!plan.canList)throw Error('The archive list does not fit in this message.');
      await add(plan.listing);
     }else{
      let left=plan.remainingBytes;
      if(chosen.length>plan.remainingSlots)throw Error('Choose fewer archive entries.');
      for(const index of chosen){
       const e=archive.entries[index] as FileEntry;
       const name=plan.labels[index];
       if(!name||e.uncompressedSize>left)throw Error('The selected entries do not fit in this message.');
       await add(new File([await entryBlob(e,left)],name));
       const item=next[next.length-1];left-=Math.max(item.original.size,item.size);
      }
     }
    }finally{await archive.close();}
   }
   if(active.current)onFiles(next);
  }catch(e){if(active.current)onError(e instanceof Error?e.message:'Could not read file.');}
  finally{reading.current=false;if(active.current)onLoading(false);}
 }
 const pickCurrent=useRef(pick);pickCurrent.current=pick;
 useEffect(()=>{
  const form=button.current?.closest('form');if(!form)return;
  function drop(e:DragEvent){if(e.dataTransfer?.files.length){e.preventDefault();void pickCurrent.current(Array.from(e.dataTransfer.files));}}
  function over(e:DragEvent){if(e.dataTransfer?.types.includes('Files'))e.preventDefault();}
  function paste(e:ClipboardEvent){if(e.clipboardData?.files.length){e.preventDefault();void pickCurrent.current(Array.from(e.clipboardData.files));}}
  form.addEventListener('drop',drop);form.addEventListener('dragover',over);form.addEventListener('paste',paste);
  return ()=>{form.removeEventListener('drop',drop);form.removeEventListener('dragover',over);form.removeEventListener('paste',paste);};
 },[]);
 useEffect(()=>{
  if(!open||!panel.current||!button.current)return;
  const place=()=>{const rect=button.current!.getBoundingClientRect();const p=panel.current!;
   p.style.left=Math.max(8,Math.min(rect.left,innerWidth-p.offsetWidth-8))+'px';
   p.style.top=Math.max(8,rect.top-p.offsetHeight-6)+'px';};
  place();panel.current.querySelector('button')?.focus();
  function outside(e:PointerEvent){if(!panel.current?.contains(e.target as Node)&&!button.current?.contains(e.target as Node))setOpen(false);}
  function escape(e:KeyboardEvent){if(e.key==='Escape'){setOpen(false);button.current?.focus();}}
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);window.addEventListener('resize',place);
  return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);window.removeEventListener('resize',place);};
 },[open]);
 function selected(input:HTMLInputElement){const items=Array.from(input.files??[]);input.value='';void pick(items);}
 return <><button ref={button} type="button" className="add-file" aria-label="Add photos or files" aria-expanded={open} title="Add photos or files"
  disabled={disabled||reading.current} onClick={()=>setOpen(!open)}>+</button>
  {open&&createPortal(<div ref={panel} className="file-menu" role="group" aria-label="Add attachments">
   {(Object.keys(icons) as (keyof typeof icons)[]).map(label=><button key={label} type="button" onClick={()=>{
    setOpen(false);button.current?.focus();
    if(label==='Camera'){if(matchMedia('(pointer:coarse)').matches)camera.current?.click();else {
      const native=(window as Window & {omhCamera?:{request:()=>Promise<boolean>}}).omhCamera;
      if(!native)setCapture(true);
      else void native.request().then(ok=>{if(ok&&active.current)setCapture(true);}).catch(()=>onError('Camera unavailable.'));
     }}
    else (label==='Photos'?photo:picker).current?.click();
   }}><svg aria-hidden="true" viewBox="0 0 24 24"><path d={icons[label]}/></svg>{label}</button>)}
  </div>,document.body)}
  <input hidden ref={camera} type="file" capture="environment" accept="image/*" aria-label="Capture a photo" onChange={e=>selected(e.currentTarget)}/>
  <input hidden ref={photo} type="file" multiple accept={pictures} aria-label="Choose photos" onChange={e=>selected(e.currentTarget)}/>
  <input hidden ref={picker} type="file" multiple aria-label="Choose files" onChange={e=>selected(e.currentTarget)}/>
  {capture&&<Camera close={()=>setCapture(false)} add={f=>{setCapture(false);void pick([f]);}}/>}
  {choice&&<ZipDialog key={choice.serial} choice={choice}/>}</>;
}
