import {useEffect,useRef,useState} from 'react';
import {BarChart,Table,TableBody,TableCell,TableHead,TableHeader,TableRow} from '@openuidev/react-ui';

type Column={name:string;type:'number'|'text'|'empty';present:number;missing:number;min?:number;mean?:number;max?:number};
type Analysis={rows:number;columns:Column[]};
const display=(n?:number)=>n===undefined?'—':n.toLocaleString(undefined,{maximumSignificantDigits:8});

export function DataAnalysis(){
 const [csv,setCsv]=useState('');
 const [result,setResult]=useState<Analysis|null>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const fileInput=useRef<HTMLInputElement>(null);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function analyze(){
  if(busy||!csv.trim())return;
  setBusy(true);setResult(null);setError('');
  const controller=new AbortController();
  request.current=controller;
  try{
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
   const session=await fetch('/api/session',{signal,cache:'no-store'});
   if(!session.ok)throw Error('Local session unavailable.');
   const {csrf}=await session.json();
   const response=await fetch('/api/analysis',{signal,method:'POST',headers:{'Content-Type':'application/json','X-OMH-CSRF':csrf},body:JSON.stringify({csv})});
   if(!response.ok)throw Error(response.status===400?'Check your CSV headers, quoting, column counts, and size.':response.status===429?'Analysis is busy. Try again.':'Analysis unavailable. Check the local runtime and execution audit.');
   setResult(await response.json() as Analysis);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Analysis failed.');}
  finally{if(!controller.signal.aborted)setBusy(false);}
 }
 return <section className="runtime-list analysis" aria-label="Data analysis">
  <h2>Data analysis</h2>
  <form onSubmit={e=>{e.preventDefault();void analyze();}}>
   <label htmlFor="csv-file">Open CSV file</label>
   <input id="csv-file" ref={fileInput} type="file" accept=".csv,text/csv" disabled={busy} onChange={async e=>{
    const file=e.currentTarget.files?.[0];
    if(!file)return;
    setResult(null);setError('');setCsv('');
    if(file.size>65536){setError('Choose a CSV file up to 64 KiB.');return;}
    setBusy(true);
    try{setCsv(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));}
    catch{setError('Could not read this file as UTF-8 CSV.');}
    finally{setBusy(false);}
   }}/>
   <label htmlFor="csv-data">CSV data</label>
   <textarea id="csv-data" rows={4} maxLength={65536} disabled={busy} value={csv} placeholder={'Region,Revenue\nEast,120\nWest,150'} onChange={e=>{if(fileInput.current)fileInput.current.value='';setCsv(e.target.value);setResult(null);setError('');}}/>
   <p>The local runtime accepts up to 64 KiB, 2,000 rows, and 24 columns. Include a header row.</p>
   <button className="runtime-refresh" disabled={busy||!csv.trim()}>{busy?'Analyzing…':'Analyze CSV'}</button>
  </form>
  {error&&<p role="alert">{error}</p>}
  {result&&<><p role="status">{result.rows} rows · {result.columns.length} columns</p>
   <figure className="analysis-chart"><figcaption>Column completeness</figcaption>
    <BarChart data={result.columns.map(c=>({Column:c.name,Present:c.present,Missing:c.missing}))} categoryKey="Column" variant="stacked" height={180}
     customPalette={['#aa7cff','#59c9d4']} showYAxis isAnimationActive={!window.matchMedia('(prefers-reduced-motion: reduce)').matches}/>
   </figure>
   <Table aria-label="Column statistics" containerStyle={{maxWidth:'100%',overflowX:'auto'}}><TableHeader><TableRow>
    {['Column','Type','Present','Missing','Min','Mean','Max'].map(label=><TableHead key={label} scope="col">{label}</TableHead>)}
   </TableRow></TableHeader><TableBody>{result.columns.map(c=><TableRow key={c.name}>
    <TableHead scope="row">{c.name}</TableHead><TableCell>{c.type}</TableCell><TableCell>{c.present}</TableCell><TableCell>{c.missing}</TableCell>
    <TableCell>{display(c.min)}</TableCell><TableCell>{display(c.mean)}</TableCell><TableCell>{display(c.max)}</TableCell>
   </TableRow>)}</TableBody></Table></>}
 </section>;
}
