import {useLayoutEffect,useRef,useState} from 'react';
import {listCustomModels,CatalogError} from '../../lib/render-models.mjs';
import {validBearer,validCustomModel} from '../../lib/custom-provider.mjs';

export type CatalogScope={
 provider:string; keyValue:string; endpoint?:string; origins?:string[];
 allowed?:string[]; custom?:boolean; discover:boolean;
};

// The browser can query an approved custom origin directly. Never turn an
// incomplete custom address into a named-provider request to the demo server.
async function requestModels(scope:CatalogScope,signal:AbortSignal){
 const {provider,keyValue,custom,endpoint,origins,allowed}=scope;
 let result:{models:string[];partial:boolean};
 if(custom){
  if(!endpoint)throw Error();
  result=await listCustomModels(endpoint,origins??[],keyValue,signal);
 }else{
  const res=await fetch('/api/models',{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',
   headers:{Authorization:'Bearer '+keyValue,'Content-Type':'application/json'},signal,
   body:JSON.stringify({provider})});
  if(!res.ok)throw new CatalogError(res.status);
  result=await res.json();
 }
 signal.throwIfAborted();
 if(!Array.isArray(result.models)||result.models.length>512||result.models.some(id=>!validCustomModel(id)))throw Error();
 const models=[...new Set(result.models.filter(id=>!id.includes(keyValue)&&(!allowed||allowed.includes(id))))];
 return {models,partial:result.partial};
}

export function useModelCatalog(scope:CatalogScope,open=false){
 const [found,setFound]=useState<string[]|null>(null);
 const [status,setStatus]=useState('');
 const [pending,setPending]=useState(false);
 const active=useRef<AbortController|null>(null);
 const identity=JSON.stringify([scope.provider,scope.endpoint,scope.origins,scope.allowed,scope.custom,scope.discover]);
 function cancel(){
  const previous=active.current;
  active.current=null;
  previous?.abort();
 }
 async function lookup(){
  if(!scope.discover||!validBearer(scope.keyValue))return;
  cancel();
  const c=new AbortController();active.current=c;
  setFound(null);setStatus('Checking models…');setPending(true);
  const timeout=setTimeout(()=>c.abort(),10000);
  try{
   const {models,partial}=await requestModels(scope,c.signal);
   if(active.current!==c)return;
   setFound(models);
   setStatus(models.length?'Found '+models.length+' selectable model'+(models.length===1?'':'s')+(partial?' (partial list).':'.'):
    'No matching models returned. The current selection has not changed.');
  }catch(err){
   if(active.current===c)setStatus((err instanceof CatalogError?err.message:'Model lookup unavailable.')+' The current selection has not changed.');
  }finally{
   clearTimeout(timeout);
   if(active.current===c){active.current=null;setPending(false);}
  }
 }
 useLayoutEffect(()=>{
  setFound(null);setPending(false);setStatus('');
  if(open)void lookup();
  return cancel;
 },[identity,scope.keyValue,open]);
 return {lookup,found,status,pending};
}
