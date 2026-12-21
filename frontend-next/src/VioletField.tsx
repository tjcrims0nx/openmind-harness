import {useEffect,useRef} from 'react';
import {makeFlow} from './flowShader';
import './violet-field.css';

const limit=(n:number)=>Math.max(-1,Math.min(1,n));

export function VioletField() {
 const ref=useRef<HTMLSpanElement>(null),canvas=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{
  const host=ref.current,surface=canvas.current,scene=host?.parentElement;
  if(!host||!surface||!scene)return;
  const motion=matchMedia('(prefers-reduced-motion: no-preference)');
  const contrast=matchMedia('(forced-colors: active), (prefers-contrast: more)');
  const pointer=matchMedia('(hover: hover) and (pointer: fine)');
  let frame=0,start=performance.now(),last=-Infinity,px=0,py=0,clientX:number|null=null,clientY=0,pending=false,interactive=false,lost=false;
  let flow:ReturnType<typeof makeFlow>=null;
  let w=scene.clientWidth,h=scene.clientHeight;
  const isActive=()=>motion.matches&&!contrast.matches&&!document.hidden;
  function draw(now:number){
   frame=0;
   if(!isActive()||!host||!scene)return;
   const t=Math.min(1,(now-start)/4000);
   if(now-last>=1000/24){
    if(clientX!==null){
     const r=scene.getBoundingClientRect();
     if(r.width&&r.height){px=limit(2*(clientX-r.left)/r.width-1);py=limit(2*(clientY-r.top)/r.height-1);}
    }
    last=now;pending=false;
    host.style.setProperty('--field-x',(px*12).toFixed(1)+'px');
    host.style.setProperty('--field-y',(py*9).toFixed(1)+'px');
    host.dataset.renderer=flow?.draw(w,h,px,py,t,scene.matches(':focus-within')?1:0)?'webgl':'css';
   }
   if(t<1||pending)frame=requestAnimationFrame(draw);
  }
  function queue(){if(!frame&&isActive())frame=requestAnimationFrame(draw);}
  function reset(){clientX=null;px=py=0;pending=true;queue();}
  function move(e:PointerEvent){
   if(!scene||e.pointerType==='touch')return;
   clientX=e.clientX;clientY=e.clientY;
   pending=true;queue();
  }
  function focusChanged(){pending=true;queue();}
  function sync(){
   if(!host||!surface||!scene)return;
   if(frame)cancelAnimationFrame(frame);frame=0;
   if(interactive){
    scene.removeEventListener('pointermove',move);scene.removeEventListener('pointerleave',reset);
    scene.removeEventListener('pointercancel',reset);interactive=false;
   }
   clientX=null;px=py=0;host.style.removeProperty('--field-x');host.style.removeProperty('--field-y');
   if(!isActive()){
    flow?.dispose();flow=null;host.dataset.renderer='css';return;
   }
   if(!flow&&!lost)flow=makeFlow(surface);
   if(pointer.matches){
    interactive=true;scene.addEventListener('pointermove',move,{passive:true});
    scene.addEventListener('pointerleave',reset);scene.addEventListener('pointercancel',reset);
   }
   pending=true;queue();
  }
  const resize=new ResizeObserver(entries=>{
   const r=entries[0]?.contentRect;if(r){w=r.width;h=r.height;pending=true;queue();}
  });
  function contextLost(e:Event){e.preventDefault();lost=true;flow?.dispose();flow=null;if(host)host.dataset.renderer='css';}
  function restored(){lost=false;sync();}
  resize.observe(host);
  scene.addEventListener('focusin',focusChanged);scene.addEventListener('focusout',focusChanged);
  surface.addEventListener('webglcontextlost',contextLost);surface.addEventListener('webglcontextrestored',restored);
  const queries=[motion,contrast,pointer];
  queries.forEach(m=>m.addEventListener('change',sync));document.addEventListener('visibilitychange',sync);sync();
  return ()=>{
   if(frame)cancelAnimationFrame(frame);resize.disconnect();flow?.dispose();
   queries.forEach(m=>m.removeEventListener('change',sync));document.removeEventListener('visibilitychange',sync);
   scene.removeEventListener('pointermove',move);scene.removeEventListener('pointerleave',reset);
   scene.removeEventListener('pointercancel',reset);scene.removeEventListener('focusin',focusChanged);
   scene.removeEventListener('focusout',focusChanged);
   surface.removeEventListener('webglcontextlost',contextLost);surface.removeEventListener('webglcontextrestored',restored);
  };
 },[]);
 return <span ref={ref} className="violet-field" aria-hidden="true">
  <svg className="field-contours" viewBox="0 0 800 360" preserveAspectRatio="none" focusable="false">
   <g fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke">
    <path d="M-30 222 Q130 370 298 254 T582 82 T850 101"/>
    <path d="M-30 231 Q130 381 300 261 T582 91 T850 109"/>
    <path d="M-30 240 Q131 392 306 266 T582 100 T850 117"/>
   </g>
  </svg>
  <canvas ref={canvas} className="field-render" width="1" height="1"/>
 </span>;
}
