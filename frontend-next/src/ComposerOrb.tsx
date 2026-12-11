import {useEffect,useRef,useState} from 'react';

export function ChatOrb({variant,active=false,drifting=false}:{variant:'silver'|'purple';active?:boolean;drifting?:boolean}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const [gpuReady,setGpuReady]=useState(false);
 useEffect(()=>{
  if(!active)return;
  const surface=canvas.current;
  const preference=matchMedia('(prefers-reduced-motion: reduce)');
  let dispose:(()=>void)|undefined;
  let generation=0;
  function sync(){
   const current=++generation;
   dispose?.(); dispose=undefined; setGpuReady(false);
   if(!surface||document.hidden||preference.matches||!('gpu' in navigator))return;
   void import('./orb/chrome-renderer').then(({startChromeOrb})=>{
    if(current!==generation)return;
    dispose=startChromeOrb(surface,
     ()=>{if(current===generation)setGpuReady(true);},
     ()=>{if(current===generation)setGpuReady(false);});
   }).catch(()=>{if(current===generation)setGpuReady(false);});
  }
  sync();
  preference.addEventListener('change',sync);
  document.addEventListener('visibilitychange',sync);
  return ()=>{
   generation++;
   dispose?.();
   preference.removeEventListener('change',sync);
   document.removeEventListener('visibilitychange',sync);
   setGpuReady(false);
  };
 },[active]);
 return <span className={'composer-orb orb-'+variant} aria-hidden="true" data-active={active?'true':undefined} data-drifting={variant==='purple'&&drifting&&!active?'true':undefined} data-renderer={active&&gpuReady?'webgpu':'css'}>
  <span className="composer-orb-fallback"/>
  {active&&<canvas ref={canvas} width={64} height={64}/>}
 </span>;
}
