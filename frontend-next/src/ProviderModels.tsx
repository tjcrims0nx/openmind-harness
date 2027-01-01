import {useId} from 'react';
import {validBearer} from '../../lib/custom-provider.mjs';
import {useModelCatalog} from './useModelCatalog';

type Props={
 provider:string; label:string; keyValue:string; endpoint?:string; origins?:string[];
 restrict?:string[]; allowed?:string[]; discover:boolean; value:string; disabled:boolean; custom?:boolean; onChange:(id:string)=>void;
};
export function ProviderModels({provider,label,keyValue,endpoint,origins,allowed,restrict,discover,value,disabled,custom,onChange}:Props){
 const {lookup,found,status,pending}=useModelCatalog({provider,keyValue,endpoint,origins,allowed:allowed??restrict,custom,discover});
 const id=useId();
 return <div className="model-section" role="group" aria-labelledby={id+'-title'}>
  <h3 id={id+'-title'}>Model</h3>
  {allowed&&<><label htmlFor={id+'-select'}>{label} model</label>
   <select id={id+'-select'} disabled={disabled||!allowed.length} value={value} onChange={e=>onChange(e.target.value)}>
    {allowed.map(model=><option key={model} value={model}>{model}</option>)}
   </select></>}
  {discover?<><p>{custom&&endpoint?'Discover sends your key directly to the approved endpoint.':'Discover sends your personal key through Render to '+label+'.'} It lists models without sending a chat. Listing is not proof of quota or access to generate.</p>
   <button type="button" disabled={disabled||pending||!validBearer(keyValue)} onClick={()=>void lookup()}>Discover models</button></>:
   <p>Model lookup isn’t supported for this endpoint. Use the configured model or enter an approved ID where available.</p>}
  {found&&found.length>0&&<><label htmlFor={id+'-found'}>Discovered models</label>
   <select id={id+'-found'} value="" disabled={disabled} onChange={e=>{if(found.includes(e.target.value))onChange(e.target.value);}}>
    <option value="">Choose a discovered model</option>{found.map(model=><option key={model} value={model}>{model}</option>)}
   </select></>}
  <span role="status" aria-live="polite">{status}</span>
 </div>;
}
