import {ModelPicker,type ModelPreferences} from './ModelPicker';
import {useRef,useState,type FormEvent} from 'react';
import type {chatRequest} from './chatContext';
import {approvedPersonalEndpoint,personalId,validPersonalModel} from './personalProviderValidation';

export type PersonalProvider={id:string;label:string;endpoint:string;approvedEndpoints:string[];discovery:boolean};
export type PersonalSession={preferences?:ModelPreferences;handle:string;endpoint:string;model:string;models:string[];partial?:boolean;note?:string};
export type PersonalApi={
 info:()=>Promise<PersonalProvider[]>;
 configure:(request:{provider:string;endpoint:string;key:string})=>Promise<{handle:string}>;
 discover:(request:{provider:string;handle:string})=>Promise<{models:string[];partial:boolean}>;
 forget:(request:{provider:string;handle:string})=>Promise<boolean>;
 send:(request:{provider:string;handle:string;model:string;messages:ReturnType<typeof chatRequest>['messages']})=>Promise<{text:string;model:string}>;
 onDelta:(listener:(event:{handle:string;text:string})=>void)=>()=>void;
 stop:(request:{provider:string;handle:string})=>Promise<boolean>;
};
export function personalProvidersApi(){
 return (window as Window & {omhPersonalProviders?:PersonalApi}).omhPersonalProviders;
}

export type Profile={provider:string;endpoint:string};
type Props={
 profiles:Profile[];
 onProfiles:(next:Profile[])=>void;
 onPreferences:(provider:string,handle:string,next:ModelPreferences)=>void;
 providers:PersonalProvider[];sessions:Record<string,PersonalSession>;busy:boolean;selected:string;
 onConfigure:(provider:string,endpoint:string,key:string)=>Promise<boolean>;
 onDiscover:(provider:string)=>Promise<void>;
 onForget:(provider:string)=>Promise<boolean>;
 onModel:(provider:string,model:string)=>void;
 onChoose:(provider:string)=>void;
};

export function PersonalProviderSettings({profiles,onProfiles,onPreferences,providers,sessions,busy,selected,onConfigure,onDiscover,onForget,onModel,onChoose}:Props){
 const [choice,setChoice]=useState('');
 const provider=providers.find(p=>p.id===choice);
 const session=provider?sessions[provider.id]:undefined;
 const [endpoint,setEndpoint]=useState('');
 const keyRef=useRef<HTMLInputElement>(null);
 const [entered,setEntered]=useState(false);
 const [notice,setNotice]=useState('');
 function changeChoice(id:string){
  if(keyRef.current)keyRef.current.value='';
  setEntered(false);setChoice(id);setEndpoint(providers.find(p=>p.id===id)?.endpoint??'');setNotice('');
 }
 async function configure(event:FormEvent){
  event.preventDefault();
  if(!provider||busy||!keyRef.current?.value||!approvedPersonalEndpoint(provider,endpoint))return;
  const key=keyRef.current.value;
  // Do not keep credentials in component state, chat checkpoints, or storage.
  keyRef.current.value='';setEntered(false);setNotice('');
  const accepted=await onConfigure(provider.id,endpoint,key);
  setNotice(accepted?'Personal connection ready for this app session. Select or enter a model before chatting.':'Connection not saved. Confirm the approved URL and re-enter your key.');
 }
 return <div className="personal-provider-settings" aria-label="Personal provider settings">
  <h4>Personal API</h4>
  <p>Enter your own key for an approved provider endpoint. The key stays in this app session only. After you confirm the recipient, the app automatically checks its models. Only Send starts chat. Provider charges may apply.</p>
  {profiles.length>0&&<details><summary>Saved profiles · this session</summary>
   <p>Profiles remember the destination only. Reconnect with a key to discover its models.</p>
   {profiles.map(profile=>{
    const target=providers.find(item=>item.id===profile.provider);
    if(!target||!approvedPersonalEndpoint(target,profile.endpoint))return null;
    const current=sessions[target.id];
    const occupied=current&&current.endpoint!==profile.endpoint;
    return <div className="session-profiles" key={JSON.stringify(profile)}>
     <button type="button" disabled={busy||occupied} onClick={()=>{changeChoice(target.id);setEndpoint(profile.endpoint);}}>
      {target.label} · {profile.endpoint}
     </button>
     <button type="button" disabled={busy} onClick={()=>onProfiles(profiles.filter(item=>item!==profile))}>Remove profile</button>
     {occupied&&<small>Forget the current key for {target.label} before switching destinations.</small>}
    </div>;
   })}
  </details>}
  <label>Personal provider<select value={choice} disabled={busy} onChange={e=>changeChoice(e.target.value)}>
   <option value="">Choose a provider</option>{providers.map(p=><option key={p.id} value={p.id}>{p.label}{sessions[p.id]?' · connected':''}</option>)}
  </select></label>
  {!providers.length&&<p role="status">Personal provider configuration unavailable.</p>}
  {provider&&!session&&<form onSubmit={configure} autoComplete="off" className="personal-provider-form">
   <label>HTTPS endpoint URL<input type="url" value={endpoint} maxLength={250} required disabled={busy} spellCheck={false} onChange={e=>{
     if(keyRef.current)keyRef.current.value='';
     setEntered(false);setEndpoint(e.target.value);
    }}/></label>
   <small>{provider.id==='custom'?'Enter an OpenAI-compatible HTTPS base or chat completions URI.':provider.approvedEndpoints.join(' · ')}</small>
   {endpoint&&!approvedPersonalEndpoint(provider,endpoint)&&<small role="alert">Check the HTTPS address for this provider.</small>}
   <label>Personal API key<input ref={keyRef} type="password" autoComplete="off" spellCheck={false} maxLength={4096} required disabled={busy} onChange={e=>setEntered(Boolean(e.target.value))}/></label>
   <button type="submit" disabled={busy||!entered||!approvedPersonalEndpoint(provider,endpoint)}>Use key and endpoint</button>
  </form>}
  {provider&&session&&<div className="personal-provider-form">
   <p>Session connection: {session.endpoint}</p>
   {!profiles.some(row=>row.provider===provider.id&&row.endpoint===session.endpoint)&&
    <button type="button" disabled={busy} onClick={()=>onProfiles([{provider:provider.id,endpoint:session.endpoint},...profiles].slice(0,20))}>
     Save profile for this session
    </button>}
   <label>Model ID<input value={session.model} maxLength={96} spellCheck={false} disabled={busy} placeholder="Enter the exact model ID" onChange={e=>onModel(provider.id,e.target.value)}/></label>
   <ModelPicker preferences={session.preferences} onPreferences={next=>onPreferences(provider.id,session.handle,next)} label={provider.id==='custom'?new URL(session.endpoint).host:provider.label}
     models={session.models} value={session.model} disabled={busy} onChange={id=>onModel(provider.id,id)}/>
   {provider.discovery?<button type="button" disabled={busy} onClick={()=>void onDiscover(provider.id)}>Discover models</button>:<small>Model discovery is not configured for this provider. Enter the exact model ID manually.</small>}
   <small>A listed ID does not guarantee chat support or access.</small>
   <small role="status">{session.note??(session.models.length?'Choose a listed model or enter its exact ID.':'No account model list has been requested.')}</small>
   <div className="personal-provider-actions">
    <button type="button" disabled={busy||!validPersonalModel(session.model,provider.id)} onClick={()=>onChoose(provider.id)}>{selected===personalId(provider.id)?'Return to chat':'Use for chat'}</button>
    <button type="button" disabled={busy} onClick={()=>{setNotice('');void onForget(provider.id).then(ok=>{if(ok)changeChoice(provider.id);else setNotice('Could not forget the connection. Sending is suspended; restart the app.');});}}>Forget key</button>
   </div>
  </div>}
  <small role="status">{notice}</small>
 </div>;
}
