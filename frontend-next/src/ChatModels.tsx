import {useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useModelCatalog,type CatalogScope} from './useModelCatalog';

type Connection=CatalogScope & {id:string;label:string;model:string};
export type Preferences={favorites:string[];recent:string[]};
type Props={
 connections:Connection[];current:string;disabled:boolean;hasContext:boolean;
 onChoose:(provider:string,model:string)=>void;onSettings:()=>void;
 preferences:Preferences;remember:(next:Preferences)=>void;
};

export function ChatModels({connections,current,disabled,hasContext,onChoose,onSettings,preferences,remember}:Props){
 const dialog=useRef<HTMLDialogElement>(null);
 const [open,setOpen]=useState(false);
 const [preview,setPreview]=useState('');
 const [query,setQuery]=useState('');
 const [confirm,setConfirm]=useState('');
 const active=connections.find(c=>c.id===current);
 const target=open?preview:current;
 const connection=connections.find(c=>c.id===target);
 const {lookup,found,pending,status}=useModelCatalog(connection??{provider:'',keyValue:'',discover:false},open);
 const options=connection?.discover?found??[]:connection?[connection.model]:[];
 const {favorites,recent}=preferences;
 const starable=!!connection?.discover;
 const matches=[...new Set([...(starable?[...favorites,...recent]:[]),...options])]
  .filter(id=>options.includes(id)&&id.toLowerCase().includes(query.trim().toLowerCase()));
 function reset(){setConfirm('');setQuery('');}
 function close(){setOpen(false);dialog.current?.close();}
 function choose(model:string){
  if(disabled||!connection||!options.includes(model))return;
  if(current===target&&model===active?.model){close();return;}
  if(hasContext&&confirm!==model){setConfirm(model);return;}
  if(starable)remember({favorites,recent:[model,...recent.filter(m=>m!==model)].slice(0,5)});
  onChoose(target,model);
  close();
 }
 function favorite(id:string){
  remember({recent,favorites:favorites.includes(id)?favorites.filter(m=>m!==id):[id,...favorites].slice(0,20)});
 }
 return <>
  <button type="button" id="chat-model" aria-haspopup="dialog" aria-expanded={open}
   title={active?active.label+' · '+active.model:'Choose model'}
   aria-label={'Choose model'+(active?' · '+active.label+' · '+active.model:'')}
   disabled={disabled} onClick={()=>{
    reset();setPreview(active?.id??connections[0]?.id??'');setOpen(true);dialog.current?.showModal();
   }}>
   <span className="model-caption">
    {active&&<small>{active.label}</small>}
    <span aria-label="Active model">{active?.model||'Choose model'}</span>
   </span>
   <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="m3 6 5 5 5-5"/></svg>
  </button>
  {createPortal(<dialog ref={dialog} className="chat-model-dialog" aria-labelledby="chat-model-title"
    onCancel={close} onClose={()=>setOpen(false)} onClick={e=>{if(e.target===e.currentTarget)close();}}
    onKeyDown={e=>{
     e.stopPropagation();
     if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();close();}
    }}>
   <div className="model-panel">
    <header><h2 id="chat-model-title">Choose model</h2><button type="button" onClick={close} aria-label="Close model picker">×</button></header>
    <label htmlFor="chat-provider">Provider</label>
    <select id="chat-provider" disabled={disabled||!connections.length} value={target} onChange={e=>{reset();setPreview(e.target.value);}}>
     {!connection&&<option value="">Set up a provider in Settings</option>}
     {connections.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}
    </select>
    {confirm?<div className="model-confirm">
     <p>Switch to <strong>{confirm}</strong> and start a new chat? This clears this tab’s conversation, draft and attachments.</p>
     <button type="button" onClick={()=>setConfirm('')}>Cancel</button>
     <button type="button" onClick={()=>choose(confirm)}>Start new chat</button>
    </div>:<>
     {starable&&<input type="search" autoComplete="off" aria-label="Filter models" placeholder="Filter models"
      value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/>}
     <p role="status">{!connection?'Connect your own key or an approved endpoint in Settings.':
      !starable?'The host sets this shared model.':options.length&&!matches.length?'No matching models.':status}</p>
     {matches.length>0&&<div role="group" aria-label="Available models" className="model-list">
      {matches.map(model=><div key={model}>
       <button type="button" aria-pressed={target===current&&active?.model===model} onClick={()=>choose(model)}>
        <span>{model}</span>
        {starable&&recent.includes(model)&&<small>Recent</small>}
        {target===current&&active?.model===model&&<span aria-hidden="true">✓</span>}
       </button>
       {starable&&<button type="button" className="model-star" aria-label={'Favorite '+model}
        aria-pressed={favorites.includes(model)} onClick={()=>favorite(model)}>{favorites.includes(model)?'★':'☆'}</button>}
      </div>)}
     </div>}
     <footer>
      <button type="button" onClick={()=>{close();onSettings();}}>Provider settings</button>
      {starable&&<button type="button" disabled={pending} onClick={()=>void lookup()}>Refresh</button>}
     </footer>
    </>}
   </div>
  </dialog>,document.body)}
 </>;
}
