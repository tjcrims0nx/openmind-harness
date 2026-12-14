// One small, inert chart declaration on the final line of standard output.
// Bad or ambiguous declarations remain ordinary text, never interpreted markup.
const marker='OMH_CHART_V1 ';
export type BarChart={title:string; labels:string[]; values:number[]};
const clean=(value:unknown,length:number):value is string=>typeof value==='string'&&
 value.trim().length>0&&Array.from(value).length<=length&&!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);

export function readPythonOutput(stdout:string):{text:string;chart?:BarChart}{
 const lines=stdout.replace(/\r\n/g,'\n').split('\n');
 while(lines.length&&lines.at(-1)==='')lines.pop();
 const last=lines.at(-1);
 if(!last?.startsWith(marker)||last.length>3600||lines.slice(0,-1).some(l=>l.startsWith(marker)))return {text:stdout};
 try{
  const spec=JSON.parse(last.slice(marker.length));
  if(!spec||typeof spec!=='object'||Object.keys(spec).sort().join(',')!=='labels,title,values'||
      !clean(spec.title,54)||!Array.isArray(spec.labels)||!Array.isArray(spec.values)||
      spec.labels.length<1||spec.labels.length>12||spec.labels.length!==spec.values.length||
      !spec.labels.every((label:unknown)=>clean(label,22))||
      !spec.values.every((n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=1e12))return {text:stdout};
  return {text:lines.slice(0,-1).join('\n'),chart:{title:spec.title,labels:spec.labels,values:spec.values}};
 }catch{return {text:stdout};}
}

export function barChartLayout(chart:BarChart){
 const min=Math.min(0,...chart.values),max=Math.max(0,...chart.values);
 const x=(value:number)=>228+344*(value-min)/(max-min||1);
 const zero=x(0);
 return {width:720,height:78+chart.labels.length*38,zero,
  rows:chart.labels.map((label,i)=>{
   const value=chart.values[i],to=x(value);
   return {label,value,x:Math.min(zero,to),width:Math.abs(to-zero),y:68+i*38};
  })};
}
