import {useId,useLayoutEffect,useRef,useState} from 'react';
import {listCustomModels,CatalogError} from '../../lib/render-models.mjs';
import {validBearer,validCustomModel} from '../../lib/custom-provider.mjs';

type Props={
 provider:string; label:string; keyValue:string; endpoint?:string; origins?:string[];
 restrict?:string[]; allowed?:string[]; discover:boolean; value:string; disabled:boolean; custom?:boolean; onChange:(id:string)=>void;
};
export function ProviderModels({provider,label,keyValue,endpoint,origins,allowed,restrict,discover,value,disabled,custom,onChange}:Props){
 const [found,setFound]=useState<string[]|null>(null),[status,setStatus]=useState(''),[pending,setPending]=useState(false);
 const active=useRef<AbortController|null>(null);
 const scope=JSON.stringify([provider,endpoint,origins,allowed,restrict]);
 useLayoutEffect(()=>{
  active.current?.abort();active.current=null;setFound(null);setPending(false);setStatus('');
  return ()=>{active.current?.abort();active.current=null;};
 },[scope,keyValue]);
 async function lookup(){
  if(!discover||disabled||pending||!validBearer(keyValue))return;
  active.current?.abort();const c=new AbortController();active.current=c;
  setFound(null);setStatus('Checking models…');setPending(true);
  const timeout=setTimeout(()=>c.abort(),10000);
  try{
   let result:{models:string[];partial:boolean};
   if(custom&&endpoint)result=await listCustomModels(endpoint,origins??[],keyValue,c.signal);
   else{
    const res=await fetch('/api/models',{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',
     headers:{Authorization:'Bearer '+keyValue,'Content-Type':'application/json'},signal:c.signal,
     body:JSON.stringify({provider})});
    if(!res.ok)throw new CatalogError(res.status);
    result=await res.json();
   }
   if(active.current!==c)return;
   if(c.signal.aborted)throw Error();
   if(!Array.isArray(result.models)||result.models.length>512||result.models.some(id=>!validCustomModel(id)))throw Error();
   const ids=[...new Set(result.models.filter(id=>(!allowed||allowed.includes(id))&&(!restrict||restrict.includes(id))))];
   setFound(ids);setStatus(ids.length?('Found '+ids.length+' selectable model'+(ids.length===1?'':'s')+(result.partial?' (partial list).':'.')+' Choose one below.'):
    'No matching models returned. The current selection has not changed.');
  }catch(err){if(active.current===c)setStatus((err instanceof CatalogError?err.message:'Model lookup unavailable.')+' The current selection has not changed.');}
  finally{clearTimeout(timeout);if(active.current===c){active.current=null;setPending(false);}}
 }
 const id=useId();
 return <div className="model-section" role="group" aria-labelledby={id+'-title'}>
  <h3 id={id+'-title'}>Model</h3>
  {allowed&&<><label htmlFor={id+'-select'}>{label} model</label>
   <select id={id+'-select'} disabled={disabled||!allowed.length} value={value} onChange={e=>onChange(e.target.value)}>
    {allowed.map(model=><option key={model} value={model}>{model}</option>)}
   </select></>}
  {discover?<><p>{custom&&endpoint?'Discover sends your key directly to the approved endpoint.':'Discover sends your personal key through Render to '+label+'.'} It lists models without sending a chat. Listing is not proof of quota or access to generate.</p>
   <button type="button" disabled={disabled||pending||!validBearer(keyValue)} onClick={lookup}>Discover models</button></>:
   <p>Model lookup isn’t supported for this endpoint. Use the configured model or enter an approved ID where available.</p>}
  {found&&found.length>0&&<><label htmlFor={id+'-found'}>Discovered models</label>
   <select id={id+'-found'} value="" disabled={disabled} onChange={e=>{if(found.includes(e.target.value))onChange(e.target.value);}}>
    <option value="">Choose a discovered model</option>{found.map(model=><option key={model} value={model}>{model}</option>)}
   </select></>}
  <span role="status" aria-live="polite">{status}</span>
 </div>;
}
