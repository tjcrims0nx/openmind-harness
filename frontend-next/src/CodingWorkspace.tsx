import {useRef,useState,type ChangeEvent} from 'react';
import {codingLimits,sourcePath,importSnapshot,reviewEdit,applyReviewed,undoReviewed,changedRegion,verifySnapshot,snippetDraft,type Snapshot,type ImportChoice,type Review,type Undo} from './localCoding';
import './coding-workspace.css';
type Props={hidden:boolean;recipient:string;recipientIdentity:string;canStage:boolean;onStage:(text:string)=>boolean};
type Event={kind:string;detail:string};
type Node={name:string;path?:string;children:Map<string,Node>};
function tree(paths:Iterable<string>){
 const root:Node={name:'',children:new Map()};
 for(const path of [...paths].sort()){
  const parts=path.split('/');let node=root;
  parts.forEach((name,i)=>{if(!node.children.has(name))node.children.set(name,{name,children:new Map()});node=node.children.get(name)!;if(i===parts.length-1)node.path=path;});
 }
 return root;
}
function Tree({node,selected,locked,onOpen}:{node:Node;selected:string;locked:boolean;onOpen:(path:string)=>void}){
 return <ul>{[...node.children.values()].map(child=><li key={child.name}>{child.path?<button type="button" aria-label={'Open '+child.path} aria-current={selected===child.path?'true':undefined} disabled={locked&&selected!==child.path} onClick={()=>onOpen(child.path!)}>{child.name}</button>:<><span className="code-folder">{child.name}/</span><Tree node={child} selected={selected} locked={locked} onOpen={onOpen}/></>}</li>)}</ul>;
}
export function CodingWorkspace({hidden,recipient,recipientIdentity,canStage,onStage}:Props){
 const [snapshot,setSnapshot]=useState<Snapshot>(()=>new Map());
 const [choices,setChoices]=useState<ImportChoice[]>([]);
 const [selected,setSelected]=useState('');
 const [editor,setEditor]=useState('');
 const [review,setReview]=useState<Review|null>(null);
 const [undo,setUndo]=useState<Undo|null>(null);
 const [check,setCheck]=useState<Awaited<ReturnType<typeof verifySnapshot>>|null>(null);
 const [history,setHistory]=useState<Event[]>([]);
 const [share,setShare]=useState<{text:string;recipient:string;identity:string}|null>(null);
 const [error,setError]=useState(''),[note,setNote]=useState('No source files selected.');
 const [busy,setBusy]=useState(false),[clearing,setClearing]=useState(false);
 const running=useRef(false),importCancel=useRef<AbortController|null>(null),editorRef=useRef<HTMLTextAreaElement>(null);
 const file=snapshot.get(selected),dirty=Boolean(file&&file.text!==editor);
 const record=(kind:string,detail:string)=>setHistory(old=>[{kind,detail},...old].slice(0,24));
 function invalidate(){setCheck(null);setReview(null);setShare(null);}
 function selectFiles(event:ChangeEvent<HTMLInputElement>){
  const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';
  if(running.current)return;
  setError('');setChoices([]);setShare(null);setReview(null);
  if(!files.length)return;
  if(files.length>codingLimits.files){setError('Choose at most 48 source files.');return;}
  try{for(const f of files){sourcePath(f.name);if(f.size>codingLimits.fileBytes)throw Error('Files must be at most 64 KiB.');}}
  catch(e){setError(e instanceof Error?e.message:'Source selection rejected.');return;}
  setChoices(files.map(file=>({file,path:file.name})));setNote('Review the selected names and virtual paths. No file content has been read.');
 }
 async function run(action:()=>Promise<void>){
  if(running.current)return;
  running.current=true;setBusy(true);setError('');
  try{await action();}catch(e){setError(e instanceof Error?e.message:'The local operation did not complete.');}
  finally{running.current=false;setBusy(false);}
 }
 function open(path:string){
  if(running.current||dirty||!snapshot.has(path))return;
  setSelected(path);setEditor(snapshot.get(path)!.text);setReview(null);setShare(null);setError('');
 }
 function doImport(){
  if(!choices.length)return;
  void run(async()=>{
   const ctl=new AbortController();importCancel.current=ctl;
   try{
    const next=await importSnapshot(snapshot,choices,ctl.signal);ctl.signal.throwIfAborted();
    setSnapshot(next);setChoices([]);invalidate();
    if(!selected){const first=next.values().next().value;if(first){setSelected(first.path);setEditor(first.text);}}
    setNote('Imported '+choices.length+' selected file(s) into the session snapshot.');record('Import','Added '+choices.length+' explicit source file(s).');
   }catch(e){if(ctl.signal.aborted){setChoices([]);setNote('Import cancelled. Snapshot unchanged.');record('Cancelled','Import cancelled before snapshot update.');return;}throw e;}
   finally{importCancel.current=null;}
  });
 }
 function cancelImport(){
  if(importCancel.current){importCancel.current.abort();return;}
  if(!running.current){setChoices([]);setNote('Selection cancelled. No content imported.');record('Cancelled','File selection cancelled.');}
 }
 function prepareReview(){if(file&&dirty)void run(async()=>{setReview(await reviewEdit(snapshot,selected,editor));setShare(null);record('Review',selected);});}
 function apply(){
  if(!review||!file||review.path!==selected||review.after.text!==editor)return;
  void run(async()=>{
   const result=await applyReviewed(snapshot,review);setSnapshot(result.snapshot);setUndo(result.undo);invalidate();
   setNote('Reviewed edit applied to snapshot only. Host files unchanged.');record('Revision',review.path+' · '+review.after.sha256.slice(0,10));
  });
 }
 function cancelReview(){setReview(null);setNote('Review cancelled; editor draft retained.');record('Cancelled','Edit review cancelled.');}
 function restore(){
  if(!undo||dirty)return;
  void run(async()=>{const next=await undoReviewed(snapshot,undo);setSnapshot(next);if(selected===undo.path)setEditor(next.get(selected)!.text);
   record('Undo',undo.path+' · '+undo.before.sha256.slice(0,10));setUndo(null);invalidate();setNote('Last reviewed revision undone in snapshot only.');});
 }
 function verify(){
  if(!snapshot.size)return;
  void run(async()=>{const result=await verifySnapshot(snapshot);setCheck(result);record('Static verification',result.files+' file(s), '+result.warnings.length+' warning(s).');});
 }
 function previewSnippet(){
  if(!file||!canStage||running.current||!editorRef.current)return;
  try{setShare({text:snippetDraft(selected,editorRef.current.value,editorRef.current.selectionStart,editorRef.current.selectionEnd),recipient,identity:recipientIdentity});setError('');}
  catch(e){setError(e instanceof Error?e.message:'Cannot stage that selection.');}
 }
 function stage(){
  if(!share||share.identity!==recipientIdentity||!canStage||running.current)return;
  if(!onStage(share.text)){setError('Chat changed. Keep the draft empty and re-check your model.');return;}
  setShare(null);record('Chat draft','Explicit excerpt from '+selected+' staged.');setNote('Selection added to chat draft. No provider request sent.');
 }
 function clear(){
  if(!clearing||running.current)return;
  setSnapshot(new Map());setChoices([]);setSelected('');setEditor('');setUndo(null);invalidate();setHistory([]);setClearing(false);setNote('Session snapshot and history cleared. Original files untouched.');
 }
 const diff=review?changedRegion(review.before.text,review.after.text):null;
 return <main className="coding-workspace" hidden={hidden} aria-labelledby="coding-title">
  <header className="coding-head"><div><span className="eyebrow">LOCAL CODING · SESSION ONLY</span><h1 id="coding-title">Coding workspace</h1><p>Work on copies of your explicitly selected UTF-8 files. Apply only reviewed edits to the snapshot. The original files, project scripts and filesystem remain untouched; no commands run.</p></div>
   <div className="coding-controls"><label className="coding-pick">Choose source files<input aria-label="Choose source files" type="file" multiple onChange={selectFiles} disabled={busy||choices.length>0}/></label><button type="button" onClick={verify} disabled={busy||!snapshot.size}>Verify snapshot</button><button type="button" onClick={restore} disabled={busy||dirty||!undo}>Undo last revision</button><button type="button" onClick={()=>setClearing(true)} disabled={busy||(!snapshot.size&&!choices.length)}>Clear snapshot</button></div></header>
  <p role="status" className="coding-note">{note}</p>{error&&<p role="alert" className="coding-alert">{error}</p>}
  {clearing&&<section aria-label="Review clearing" className="coding-card"><p>Clear this in-memory project copy, editor draft and revision history? This will not clear a coding chat; use New chat for that.</p><div className="coding-controls"><button type="button" onClick={()=>setClearing(false)}>Keep snapshot</button><button type="button" disabled={busy} onClick={clear}>Confirm clear</button></div></section>}
  {!!choices.length&&<section className="coding-card" aria-label="Review file selection"><h2>Review file selection</h2><p>Optional virtual paths organize copies. Import reads only these selected files, without accessing any other paths.</p>
   {choices.map((choice,i)=><label className="coding-path" key={i}>{choice.file.name} · {choice.file.size} bytes<input aria-label={'Virtual path for '+choice.file.name} value={choice.path} disabled={busy} maxLength={codingLimits.path} onChange={e=>setChoices(old=>old.map((c,j)=>j===i?{...c,path:e.target.value}:c))}/></label>)}
   <div className="coding-controls"><button type="button" disabled={busy} onClick={doImport}>Import selected files</button><button type="button" onClick={cancelImport}>Cancel import</button></div></section>}
  <div className="coding-grid"><aside className="coding-card coding-tree" aria-label="Project files"><h2>Project files ({snapshot.size}/{codingLimits.files})</h2>{!snapshot.size?<p>Choose files to begin. No folders are scanned automatically.</p>:<Tree node={tree(snapshot.keys())} selected={selected} locked={busy||dirty} onOpen={open}/>}</aside>
   <section className="coding-card coding-edit" aria-label="Source editor"><h2>{file?file.path:'Source editor'}</h2>{file?<><p className="coding-hash">Snapshot SHA-256: {file.sha256}</p>
    <label htmlFor="coding-editor">Source draft {dirty?'· changes not applied':'· matches snapshot'}</label><textarea id="coding-editor" ref={editorRef} spellCheck={false} autoCorrect="off" autoCapitalize="off" value={editor} maxLength={codingLimits.fileBytes} disabled={busy} onChange={e=>{setEditor(e.target.value);setReview(null);setShare(null);}}/>
    <div className="coding-controls"><button type="button" onClick={prepareReview} disabled={busy||!dirty}>Review edit</button><button type="button" disabled={busy||!dirty} onClick={()=>{setEditor(file.text);setReview(null);setShare(null);setNote('Editor draft discarded; snapshot unchanged.');record('Cancelled','Uncommitted edit discarded.');}}>Discard draft</button><button type="button" disabled={busy||!canStage} onClick={previewSnippet}>Review selected text for chat</button></div>
    <p>Use a connected personal provider session and an empty new chat (or the same already-reviewed coding chat) to stage an excerpt. Runtime-managed slots do not verify a personal recipient. To use a model reply, copy it, return here, open one file, and paste the proposed replacement into its editor. Review and apply manually. Replies never modify files automatically.</p></>:<p>No source file open.</p>}</section></div>
  {review&&diff&&<section className="coding-card" aria-label="Review proposed edit"><h2>Review proposed edit</h2><p>{review.path} · {diff.prefix} leading and {diff.suffix} trailing unchanged line(s); changed region below.</p><p className="coding-hash">Expected base: {review.before.sha256}<br/>Proposed: {review.after.sha256}</p>
   <div className="coding-diff"><div><h3>Before ({diff.removed.length} line(s))</h3><pre>{diff.removed.join('\n')}</pre></div><div><h3>After ({diff.added.length} line(s))</h3><pre>{diff.added.join('\n')}</pre></div></div>
   <div className="coding-controls"><button type="button" disabled={busy||review.after.text!==editor} onClick={apply}>Apply reviewed edit</button><button type="button" disabled={busy} onClick={cancelReview}>Cancel review</button></div></section>}
  {share&&<section className="coding-card" aria-label="Review source for chat"><h2>Review source excerpt for chat</h2><p>Recipient: {share.recipient}. Only the displayed virtual path and selected visible text are staged. Nothing is sent now. Coding chat and its draft are session-only, even if encrypted saving is enabled for ordinary chats. All turns are bound to this exact account and model until a new chat. Check the excerpt for secrets before continuing, then use normal Send.</p><pre>{share.text}</pre><div className="coding-controls"><button type="button" disabled={!canStage||share.identity!==recipientIdentity||busy} onClick={stage}>Add to chat draft</button><button type="button" onClick={()=>{setShare(null);record('Cancelled','Chat excerpt not staged.');}}>Cancel excerpt</button></div></section>}
  {check&&<section className="coding-card" aria-label="Static verification"><h2>Static verification</h2><p>{check.files} files · {check.bytes} UTF-8 bytes · {check.warnings.length} warning(s). SHA-256, JSON syntax, merge markers and whitespace checked. No compilation or scripts executed.</p>{check.warnings.length>0&&<ul>{check.warnings.map(w=><li key={w}>{w}</li>)}</ul>}</section>}
  <section className="coding-card" aria-label="Local revision and task history"><h2>Local revision &amp; task history</h2><p>Last 24 session events. Not an autonomous agent queue.</p>{history.length?<ol>{history.map((entry,i)=><li key={i}><strong>{entry.kind}</strong> · {entry.detail}</li>)}</ol>:<p>No actions yet.</p>}</section>
 </main>;
}
