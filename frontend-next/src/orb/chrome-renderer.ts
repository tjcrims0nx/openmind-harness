/// <reference types="@webgpu/types" />
import {orbShaderSource} from './shader-source';
import {orbUniformFloatCount,writeOrbUniforms} from './orb-uniforms';
import {chromeThinking} from './chrome-preset';

// Render only one small, 30 FPS chrome orb while its component is mounted.
export function startChromeOrb(canvas:HTMLCanvasElement,onReady:()=>void,onFallback:()=>void){
 let disposed=false, frame=0, device:GPUDevice|undefined, context:GPUCanvasContext|undefined;
 let uniform:GPUBuffer|undefined;
 function dispose(){
  if(disposed)return;
  disposed=true;
  cancelAnimationFrame(frame);
  context?.unconfigure();
  uniform?.destroy();
  device?.destroy();
 }
 function fallback(){if(!disposed){dispose();onFallback();}}
 async function start(){
  const gpu=navigator.gpu;
  if(!gpu){fallback();return;}
  const adapter=await gpu.requestAdapter({powerPreference:'low-power'});
  if(disposed)return;
  if(!adapter){fallback();return;}
  const created=await adapter.requestDevice();
  if(disposed){created.destroy();return;}
  device=created;
  void created.lost.then(fallback);
  created.addEventListener('uncapturederror',event=>{event.preventDefault();fallback();});
  const shader=created.createShaderModule({code:orbShaderSource});
  const info=await shader.getCompilationInfo();
  if(disposed)return;
  if(info.messages.some(m=>m.type==='error')){fallback();return;}
  const format=gpu.getPreferredCanvasFormat();
  const pipeline=await created.createRenderPipelineAsync({
   layout:'auto',primitive:{topology:'triangle-list'},
   vertex:{module:shader,entryPoint:'vs_main'},
   fragment:{module:shader,entryPoint:'fs_main',targets:[{format}]},
  });
  if(disposed)return;
  context=canvas.getContext('webgpu')??undefined;
  if(!context){fallback();return;}
  context.configure({device:created,format,alphaMode:'premultiplied'});
  const values=new Float32Array(orbUniformFloatCount);
  uniform=created.createBuffer({size:values.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const bindings=created.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:uniform}}]});
  let last=-Infinity, ready=false;
  const started=performance.now();
  function draw(now:number){
   if(disposed||!context||!uniform)return;
   try{
    if(now-last>=32){
     last=now;
     const pixels=Math.min(128,Math.max(32,Math.round(canvas.clientWidth*Math.min(devicePixelRatio||1,2))));
     if(canvas.width!==pixels||canvas.height!==pixels){canvas.width=pixels;canvas.height=pixels;}
     writeOrbUniforms(values,pixels,pixels,(now-started)/1000,chromeThinking);
     created.queue.writeBuffer(uniform,0,values);
     const commands=created.createCommandEncoder();
     const pass=commands.beginRenderPass({colorAttachments:[{
      view:context.getCurrentTexture().createView(),clearValue:{r:0,g:0,b:0,a:0},loadOp:'clear',storeOp:'store',
     }]});
     pass.setPipeline(pipeline);
     pass.setBindGroup(0,bindings);
     pass.draw(3);
     pass.end();
     created.queue.submit([commands.finish()]);
     if(!ready){ready=true;onReady();}
    }
    frame=requestAnimationFrame(draw);
   }catch{fallback();}
  }
  frame=requestAnimationFrame(draw);
 }
 void start().catch(fallback);
 return dispose;
}
