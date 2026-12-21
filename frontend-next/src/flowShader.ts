// Original OMH contour shader, not a registry shader. Draw only when asked.
const vertex='attribute vec2 pos;void main(){gl_Position=vec4(pos,0.,1.);}';
const fragment=`precision mediump float;
uniform vec2 size, aim;
uniform float phase, focus;
void main(){
 vec2 p=gl_FragCoord.xy/size;
 p.y=1.-p.y; p-=aim*vec2(.018,.015);
 float u=p.x;
 float sweep=.69-.45*u+.22*sin(u*6.2-.65)+.025*sin(7.*u+phase*2.);
 float strands=0., bloom=0.;
 for(int i=0;i<5;i++){
  float j=float(i);
  float d=abs(p.y-sweep-(j-2.)*(.022+.012*cos(6.*u+j*.4)));
  strands+=exp(-d*260.)*(.54-.065*j);
  bloom+=exp(-d*28.)*.105;
 }
 float side=.22+.78*smoothstep(.12,.48,abs(u-.49));
 float trace=exp(-abs(u-(phase*1.3-.15))*18.)*(1.-smoothstep(.86,1.,phase));
 vec3 ink=mix(vec3(.59,.30,.90),vec3(.83,.65,1.),smoothstep(.13,.87,u));
 ink=mix(ink,vec3(.52,.87,.90),.65*trace);
 float alpha=clamp((strands*(.64+trace*.62+focus*.20)+bloom)*side,0.,.81);
 gl_FragColor=vec4(ink,alpha);
}`;

export function makeFlow(canvas:HTMLCanvasElement) {
 const gl=canvas.getContext('webgl',{alpha:true,antialias:false,depth:false,stencil:false,
  premultipliedAlpha:false,powerPreference:'low-power',preserveDrawingBuffer:false});
 if(!gl)return null;
 const shaders:WebGLShader[]=[];
 const program=gl.createProgram(), buffer=gl.createBuffer();
 let disposed=false;
 function dispose(){
  if(disposed)return;
  disposed=true;
  if(!gl||gl.isContextLost())return;
  gl.deleteProgram(program);gl.deleteBuffer(buffer);shaders.forEach(s=>gl.deleteShader(s));
 }
 try{
  if(!program||!buffer)throw Error();
  for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const){
   const shader=gl.createShader(type);if(!shader)throw Error();
   shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);
   if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error();
   gl.attachShader(program,shader);
  }
  gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error();
  gl.useProgram(program);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
  const pos=gl.getAttribLocation(program,'pos');gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
  const size=gl.getUniformLocation(program,'size'),aim=gl.getUniformLocation(program,'aim');
  const phase=gl.getUniformLocation(program,'phase'),focus=gl.getUniformLocation(program,'focus');
  return {dispose,draw(w:number,h:number,x:number,y:number,t:number,f:number){
   if(disposed||gl.isContextLost()||w<=0||h<=0)return false;
   // Bound graphic memory even on a high-DPI 4K screen. CSS scales soft contours.
   const k=Math.min(1,960/w,600/h),pw=Math.max(1,Math.round(w*k)),ph=Math.max(1,Math.round(h*k));
   if(canvas.width!==pw)canvas.width=pw;if(canvas.height!==ph)canvas.height=ph;
   gl.viewport(0,0,pw,ph);gl.uniform2f(size,pw,ph);gl.uniform2f(aim,x,y);
   gl.uniform1f(phase,t);gl.uniform1f(focus,f);gl.drawArrays(gl.TRIANGLES,0,3);
   return true;
  }};
 }catch{dispose();return null;}
}
