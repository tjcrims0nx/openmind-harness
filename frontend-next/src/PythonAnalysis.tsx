import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {downloadFile} from './FileTools';
import {barChartLayout,readPythonOutput,type BarChart} from './pythonArtifacts';
import type {LocalFile} from './chatFiles';
const isPythonWorkbook=(name:string)=>/\.xlsx$/i.test(name);
const pythonInputLimit=20*1024;

type ExecutionResult={status:string;stdout?:string;stderr?:string};
export type PythonAnalysisAPI={
 available:()=>Promise<boolean>;
 run:(request:{source:string;attachment?:{name:string;data:string}})=>Promise<ExecutionResult>;
 stop:()=>Promise<boolean>;
};
export function pythonAnalysisApi(){
 return (window as Window&{omhDesktopPython?:PythonAnalysisAPI}).omhDesktopPython;
}
export function canAnalyzeAttachment(attachment:LocalFile){
 return attachment.type==='text/plain'&&attachment.size>0&&(isPythonWorkbook(attachment.name)||attachment.size<=pythonInputLimit)&&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(attachment.name);
}

function statusText(status:string){
 switch(status){
  case 'cancelled':return 'Python execution canceled.';
  case 'busy':return 'Another analysis is already running or awaiting approval.';
  case 'rate-limited':return 'Run limit reached. Try again in a minute.';
  case 'invalid':return 'Use code up to 8 KiB and, optionally, one valid UTF-8 text attachment up to 20 KiB.';
  case 'timed-out':return 'Execution reached the time limit.';
  case 'resource-limit':return 'Execution reached a resource limit.';
  case 'failed':return 'The isolated Python run failed.';
  default:return 'Secure Python execution is not available.';
 }
}

const colors={background:'#191226',text:'#f8f0ff',positive:'#bc73ff',negative:'#61dcd3',axis:'#9586a4'};
function chartToPng(chart:BarChart,onError:()=>void){
 const layout=barChartLayout(chart),canvas=document.createElement('canvas');
 canvas.width=layout.width*2;canvas.height=layout.height*2;
 const ctx=canvas.getContext('2d');
 if(!ctx){onError();return;}
 ctx.scale(2,2);ctx.fillStyle=colors.background;ctx.fillRect(0,0,layout.width,layout.height);
 ctx.fillStyle=colors.text;ctx.font='bold 24px sans-serif';
 ctx.fillText(chart.title,18,36,684);
 ctx.strokeStyle=colors.axis;ctx.beginPath();ctx.moveTo(layout.zero,55);ctx.lineTo(layout.zero,layout.height-15);ctx.stroke();
 ctx.font='16px sans-serif';
 for(const row of layout.rows){
  ctx.fillStyle=row.value<0?colors.negative:colors.positive;ctx.fillRect(row.x,row.y-12,row.width,22);
  ctx.fillStyle=colors.text;ctx.textAlign='left';ctx.fillText(row.label,18,row.y+5,199);
  ctx.textAlign='right';ctx.fillText(String(row.value),702,row.y+5,119);
 }
 canvas.toBlob(blob=>{if(blob)downloadFile(blob,'python-chart.png');else onError();},'image/png');
}
function ChartView({chart,onError}:{chart:BarChart;onError:()=>void}){
 const layout=barChartLayout(chart),labelsClip=useId();
 return <figure className="python-chart" aria-label="Python bar chart">
  <figcaption>{chart.title}</figcaption>
  <svg viewBox={`0 0 ${layout.width} ${layout.height}`} aria-hidden="true">
   <defs><clipPath id={labelsClip}><rect x={18} width={200} height={layout.height}/></clipPath></defs>
   <rect width={layout.width} height={layout.height} fill={colors.background}/>
   <line x1={layout.zero} x2={layout.zero} y1={54} y2={layout.height-15} stroke={colors.axis}/>
   {layout.rows.map((row,i)=><g key={i}>
    <rect x={row.x} y={row.y-12} width={row.width} height={22} fill={row.value<0?colors.negative:colors.positive}/>
    <text x={18} y={row.y+5} clipPath={"url(#"+labelsClip+")"} fill={colors.text} fontSize={16}>{row.label}</text>
    <text x={702} y={row.y+5} textAnchor="end" fill={colors.text} fontSize={16}>{row.value}</text>
   </g>)}
  </svg>
  <ul className="sr-only" aria-label="Chart values">{layout.rows.map((row,i)=><li key={i}>{row.label}: {row.value}</li>)}</ul>
  <button type="button" onClick={()=>chartToPng(chart,onError)}>Download chart PNG</button>
 </figure>;
}

export function PythonAnalysis({api,attachment,clearAttachment}:{api:PythonAnalysisAPI;attachment?:LocalFile;clearAttachment:()=>void}){
 const [available,setAvailable]=useState<boolean|null>(null);
 const running=useRef(false);
 const [source,setSource]=useState('');
 const [pending,setPending]=useState(false);
 const [notice,setNotice]=useState('');
 const [downloadError,setDownloadError]=useState(false);
 const [result,setResult]=useState<ExecutionResult>();
 const workbook=attachment&&isPythonWorkbook(attachment.name)?attachment:undefined;
 const [prepared,setPrepared]=useState<{file:LocalFile;data?:string;size?:number;error?:true}>();
 const workbookInput=prepared?.file===workbook?prepared:undefined;
 useEffect(()=>{
  if(!workbook)return;
  let current=true;
  void import('./pythonWorkbook').then(({pythonWorkbookInput})=>pythonWorkbookInput(workbook.original))
   .then(data=>{if(current)setPrepared({file:workbook,...data});},()=>{if(current)setPrepared({file:workbook,error:true});});
  return ()=>{current=false;};
 },[workbook]);
 const tooLarge=new TextEncoder().encode(source).length>8192;
 useEffect(()=>{
  let mounted=true;
  void api.available().then(value=>{if(mounted)setAvailable(value);},()=>{if(mounted)setAvailable(false);});
  return ()=>{mounted=false;if(running.current)void api.stop().catch(()=>false);};
 },[api]);
 async function run(event:FormEvent){
  event.preventDefault();
  if(!available||running.current||!source.trim()||tooLarge||(workbook&&!workbookInput?.data))return;
  running.current=true;setPending(true);setResult(undefined);setDownloadError(false);setNotice('Waiting for your approval or the sandbox result.');
  try{
   const next=await api.run(attachment?{source,attachment:{name:attachment.name,data:workbookInput?.data??attachment.data}}:{source});
   if(next.status==='ok'){setResult(next);setNotice('Python finished. Nothing was sent to a provider.');}
   else setNotice(statusText(next.status));
  }catch{setNotice(statusText('unavailable'));}
  finally{running.current=false;setPending(false);}
 }
 const output=result&&readPythonOutput(result.stdout||'');
 return <section aria-label="Local Python analysis" className="native-file-library">
  <h2>Local Python analysis</h2>
  <p>Approve each run. Only the text attachment you select in chat is passed to Python. It cannot access other files, saved chats, keys, or the network. Code and results aren’t added to the chat.</p>
  {attachment?<div>
   <p>Selected input: <strong>{attachment.name}</strong> ({workbook?(workbookInput?.size??'—'):attachment.size} UTF-8 bytes). Read it in the script as <code>omh_input</code>.</p>
   {workbook&&<p>Read worksheet names and cell addresses with <code>json.loads(omh_input)['sheets']</code>. Cached values are text; formulas aren’t run.</p>}
   {workbook&&!workbookInput&&<p role="status">Preparing worksheet data locally…</p>}
   {workbookInput?.error&&<p role="alert">Cannot prepare this workbook. Reattach a supported .xlsx with worksheet data under 20 KiB.</p>}
   <button type="button" disabled={pending} onClick={clearAttachment}>Remove analysis input</button>
  </div>:<p>To analyze a file, attach it in chat and choose <strong>Analyze locally</strong> next to its name. Supports text, extracted Office text, and structured XLSX values up to 20 KiB. You don’t have to send a message.</p>}
  {available===true?<form className="settings-python-form" aria-label="Run isolated Python" onSubmit={event=>void run(event)}>
   <label htmlFor="omh-python-source">Python code</label>
   <textarea id="omh-python-source" spellCheck={false} autoCapitalize="off" autoComplete="off" placeholder="Write Python code…" rows={7} maxLength={8192} value={source} readOnly={pending} onChange={event=>setSource(event.target.value)}/>
   <div className="settings-action-row">
   <button type="submit" className="primary" disabled={pending||!source.trim()||tooLarge||Boolean(workbook&&!workbookInput?.data)}>Review and run Python</button>
   {pending&&<button type="button" onClick={()=>void api.stop().catch(()=>false)}>Stop</button>}
   </div>
  </form>:<p>{available===null?'Checking sandbox availability…':'A verified Python sandbox isn’t available on this installation.'}</p>}
  <details><summary>How to make a chart</summary>
   <p>Print a final line with <code>OMH_CHART_V1 </code> and JSON containing a title, 1–12 labels, and the same number of finite values. The app draws the chart locally.</p>
   <pre>{`import json
print("OMH_CHART_V1 " + json.dumps({
    "title": "Samples", "labels": ["A", "B"], "values": [3, 7]
}))`}</pre>
  </details>
  {tooLarge&&<p>Code exceeds 8 KiB.</p>}
  <p role="status">{notice}</p>
  {result&&output&&<section aria-label="Python output">
   <pre aria-label="Standard output" tabIndex={0}>{output.text||'(no output)'}</pre>
   {result.stderr&&<pre aria-label="Standard error" tabIndex={0}>{result.stderr}</pre>}
   {output.text&&<button type="button" onClick={()=>downloadFile(new Blob([output.text],{type:'text/plain;charset=utf-8'}),'python-output.txt')}>Download output text</button>}
   {output.chart&&<ChartView chart={output.chart} onError={()=>setDownloadError(true)}/>}
   {downloadError&&<p role="alert">Could not export the chart image.</p>}
  </section>}
 </section>;
}
