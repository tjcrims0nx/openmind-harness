import {useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import './model-picker.css';

export type ModelPreferences={favorites:string[];recent:string[]};
type Props={preferences?:ModelPreferences;onPreferences?:(next:ModelPreferences)=>void;compact?:boolean;status?:string;onOpen?:()=>void;onClose?:()=>void;label:string;models:string[];value:string;disabled:boolean;onChange:(model:string)=>void};
export function ModelPicker({preferences,onPreferences,compact,status,onOpen,onClose,label,models,value,disabled,onChange}:Props){
 const ref=useRef<HTMLDialogElement>(null);
 const title=useId();
 const [query,setQuery]=useState('');
 const {favorites,recent}=preferences??{favorites:[],recent:[]};
 function rank(model:string){
  if(favorites.includes(model))return 0;
  const index=recent.indexOf(model);
  return index<0?recent.length+1:index+1;
 }
 function favorite(model:string){
  onPreferences?.({recent,favorites:favorites.includes(model)?favorites.filter(id=>id!==model):[model,...favorites]});
 }
 function select(model:string){
  ref.current?.close();
  onPreferences?.({favorites,recent:[model,...recent.filter(id=>id!==model)].slice(0,5)});
  onChange(model);
 }
 // Preferences rank only current provider results. Neither list may create a row.
 const matches=models.filter(model=>model.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b)=>rank(a)-rank(b));
 if(!compact&&(!models.length||disabled))return null;
 const popup=<dialog className="omh-model-picker" aria-labelledby={title} ref={ref} onClose={onClose} onKeyDown={e=>{
    e.stopPropagation();
    // A search input can consume Escape to clear its text. Dismiss only
    // this nested chooser and keep the surrounding provider form open.
    if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.close();}
   }}>
   <header>
    <div><strong id={title}>{label} models</strong>
     <span className="omh-model-count" aria-live="polite" aria-atomic="true">
      {matches.length===models.length?models.length+' listed':matches.length+' of '+models.length+' shown'}
     </span>
    </div>
    <button type="button" aria-label="Close" onClick={()=>ref.current?.close()}>
     <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none">
      <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/>
     </svg>
    </button>
   </header>
   <input aria-label="Filter models" placeholder="Filter models" type="search" value={query} autoComplete="off" spellCheck={false}
     onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/>
   <div role="group" aria-label="Available models">
    {matches.map(model=><div className="model-option" key={model}><button type="button" aria-pressed={model===value}
      onClick={()=>select(model)}><span>{model}</span><span aria-hidden="true">{recent.includes(model)&&<small>Recent </small>}{model===value?'✓':''}</span></button>
      {onPreferences&&<button className="model-star" type="button" title="Favorite this model for this connection"
       aria-label="Favorite model" aria-pressed={favorites.includes(model)} aria-description={model}
       onClick={()=>favorite(model)}>{favorites.includes(model)?'★':'☆'}</button>}
    </div>)}
    {!matches.length&&<p role="status">{models.length?'No matching models.':status||'No models available. Check Settings.'}</p>}
   </div>
  </dialog>;
 return <>
  <button type="button" disabled={disabled} aria-haspopup="dialog"
    id={compact?'chat-model':undefined}
    className={compact?'composer-model':'omh-choose-model'}
    aria-label={compact?'Choose chat model · '+label:undefined}
    title={compact?label+' · '+value:undefined}
    onClick={()=>{setQuery('');onOpen?.();ref.current?.showModal();}}>
    {compact?<><span aria-label="Active model">{value||'Choose model'}</span>
     <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg></>:'Choose model · '+label}
  </button>
  {compact?createPortal(popup,document.body):popup}
 </>;
}
