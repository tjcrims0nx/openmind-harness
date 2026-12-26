import {useLayoutEffect,useRef,useState,type MouseEvent} from 'react';
type CopyState='idle'|'copying'|'copied'|'error'|'busy';
// Serialize only in-flight writes; never queue a write after the click's user activation.
let clipboardWriteInFlight=false;
const copyFailure="Couldn't copy. Select and copy the reply manually.";
export function ReplyDownloads({text}:{text:string}){
 const [copyState,setCopyState]=useState<CopyState>('idle');
 const attempt=useRef(0),pending=useRef(false);
 // A restored/replaced conversation can reuse this component's position.
 // Discard previous feedback and never let its asynchronous result label the new reply.
 useLayoutEffect(()=>{
  ++attempt.current;pending.current=false;setCopyState('idle');
  return ()=>{++attempt.current;};
 },[text]);
 async function copyReply(event:MouseEvent<HTMLButtonElement>){
  if(!event.nativeEvent.isTrusted||navigator.userActivation?.isActive===false){setCopyState('error');return;}
  if(pending.current||!text.trim())return;
  if(clipboardWriteInFlight){setCopyState('busy');return;}
  clipboardWriteInFlight=true;pending.current=true;
  const current=++attempt.current;
  setCopyState('copying');
  try{
   // Invoke the native browser clipboard synchronously within the real click,
   // before awaiting anything else. Only exact, plain reply text leaves the app.
   if(!window.isSecureContext||typeof navigator.clipboard?.writeText!=='function')throw Error('Clipboard unavailable');
   await navigator.clipboard.writeText(text);
   if(attempt.current===current)setCopyState('copied');
  }catch{
   // Do not substitute a download, hidden input, network request, or other clipboard access.
   if(attempt.current===current)setCopyState('error');
  }finally{
   clipboardWriteInFlight=false;
   if(attempt.current===current)pending.current=false;
  }
 }
 return <div className="reply-copy-footer"><button type="button" className="reply-copy" disabled={copyState==='copying'||!text.trim()} onClick={event=>void copyReply(event)}>Copy reply</button>
  <span className="reply-copy-status" role="status" aria-live="polite">{copyState==='copying'?'Copying…':copyState==='copied'?'Copied.':copyState==='error'?copyFailure:copyState==='busy'?'Another copy is in progress. Try again.':''}</span>
 </div>;
}
