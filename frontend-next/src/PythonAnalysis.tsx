import {useEffect,useState,type FormEvent} from 'react';

type ExecutionResult={status:string;stdout?:string;stderr?:string};
export type PythonAnalysisAPI={
 available:()=>Promise<boolean>;
 run:(request:{source:string})=>Promise<ExecutionResult>;
 stop:()=>Promise<boolean>;
};
export function pythonAnalysisApi(){
 return (window as Window&{omhDesktopPython?:PythonAnalysisAPI}).omhDesktopPython;
}

function statusText(status:string){
 switch(status){
  case 'cancelled':return 'Python execution canceled.';
  case 'busy':return 'Another analysis is already running or awaiting approval.';
  case 'rate-limited':return 'Run limit reached. Try again in a minute.';
  case 'invalid':return 'Enter Python code within the 8 KiB limit.';
  case 'timed-out':return 'Execution reached the time limit.';
  case 'resource-limit':return 'Execution reached a resource limit.';
  case 'failed':return 'The isolated Python run failed.';
  default:return 'Secure Python execution is not available.';
 }
}

export function PythonAnalysis({api}:{api:PythonAnalysisAPI}){
 const [available,setAvailable]=useState<boolean|null>(null);
 const [source,setSource]=useState('');
 const [pending,setPending]=useState(false);
 const [notice,setNotice]=useState('');
 const [result,setResult]=useState<ExecutionResult>();
 const tooLarge=new TextEncoder().encode(source).length>8192;
 useEffect(()=>{
  let mounted=true;
  void api.available().then(value=>{if(mounted)setAvailable(value);},()=>{if(mounted)setAvailable(false);});
  return ()=>{mounted=false;};
 },[api]);
 async function run(event:FormEvent){
  event.preventDefault();
  if(!available||pending||!source.trim()||tooLarge)return;
  setPending(true);setResult(undefined);setNotice('Waiting for your approval or the sandbox result.');
  try{
   const next=await api.run({source});
   if(next.status==='ok'){setResult(next);setNotice('Python finished. Nothing was sent to a provider.');}
   else setNotice(statusText(next.status));
  }catch{setNotice(statusText('unavailable'));}
  finally{setPending(false);}
 }
 return <section aria-label="Local Python analysis" className="native-file-library">
  <h2>Local Python analysis</h2>
  <p>Run Python offline after approving each run. Your saved files, chats, and provider keys are not accessible to Python. Code and results aren’t added to the chat.</p>
  {available===true?<form aria-label="Run isolated Python" onSubmit={event=>void run(event)}>
   <label htmlFor="omh-python-source">Python code</label>
   <textarea id="omh-python-source" spellCheck={false} rows={7} maxLength={8192} value={source} readOnly={pending} onChange={event=>setSource(event.target.value)}/>
   <button type="submit" disabled={pending||!source.trim()||tooLarge}>Review and run Python</button>
   {pending&&<button type="button" onClick={()=>void api.stop().catch(()=>false)}>Stop</button>}
  </form>:<p>{available===null?'Checking sandbox availability…':'A verified Python sandbox isn’t available on this installation.'}</p>}
  {tooLarge&&<p>Code exceeds 8 KiB.</p>}
  <p role="status">{notice}</p>
  {result&&<section aria-label="Python output">
   <pre aria-label="Standard output" tabIndex={0}>{result.stdout||'(no output)'}</pre>
   {result.stderr&&<pre aria-label="Standard error" tabIndex={0}>{result.stderr}</pre>}
  </section>}
 </section>;
}
