import {useEffect,useLayoutEffect,useRef,useState} from 'react';

type Request={id:string;binding:string;agent:string;name:'workspace_read';path:string;expiresAt:number;decision:'pending'};
type Decision='allow'|'deny';
function validRequest(value:unknown):value is Request{
 if(!value||typeof value!=='object')return false;
 const r=value as Record<string,unknown>;
 return typeof r.id==='string'&&typeof r.binding==='string'&&/^[a-f0-9]{64}$/.test(r.binding)&&
  typeof r.agent==='string'&&['planner','reviewer','tester'].includes(r.agent)&&r.name==='workspace_read'&&
  typeof r.path==='string'&&r.path.length<=512&&typeof r.expiresAt==='number'&&Number.isFinite(r.expiresAt)&&r.decision==='pending';
}
async function post(route:'list'|'decide',body:unknown,token:string,signal:AbortSignal){
 const session=await fetch('/api/session',{signal,cache:'no-store'});
 if(!session.ok)throw Error('Local session unavailable.');
 const {csrf}=await session.json() as {csrf:string};
 const response=await fetch('/api/native/approvals/'+route,{method:'POST',headers:{
  'Content-Type':'application/json','X-OMH-CSRF':csrf,'X-OMH-Admin-Token':token},
  body:JSON.stringify(body),signal,cache:'no-store'});
 if(!response.ok)throw Error(response.status===403?'Administrator authorization required.':response.status===409?
  'Request expired or was already decided. Refresh approvals.':'Approval request failed (HTTP '+response.status+').');
 return response.json();
}
export function NativeApprovals({available}:{available:boolean}){
 const [requests,setRequests]=useState<Request[]>([]);
 const [loaded,setLoaded]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [busy,setBusy]=useState(false);
 const [action,setAction]=useState<{kind:'list'}|{kind:'decide';request:Request;decision:Decision}|null>(null);
 const dialog=useRef<HTMLDialogElement>(null);
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 useLayoutEffect(()=>{
  const target=dialog.current;
  if(!action||!target)return;
  target.showModal();
  return ()=>target.close();
 },[action]);
 useEffect(()=>{
  if(!available){controller.current?.abort();setAction(null);setRequests([]);setLoaded(false);}
 },[available]);
 async function execute(selected:NonNullable<typeof action>,token:string){
  if(busy||!available||!token)return;
  const abort=new AbortController();
  controller.current=abort;setBusy(true);setError('');setNotice('');
  try{
   const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(12000)]);
   if(selected.kind==='list'){
    const payload=await post('list',{},token,signal) as {requests?:unknown};
    if(!Array.isArray(payload.requests)||!payload.requests.every(validRequest))throw Error('Invalid approval list.');
    if(!abort.signal.aborted){setRequests(payload.requests);setLoaded(true);}
   }else{
    const {id,binding}=selected.request;
    const payload=await post('decide',{id,binding,decision:selected.decision},token,signal) as {accepted?:boolean};
    if(payload.accepted!==true)throw Error('Approval decision not acknowledged.');
    if(!abort.signal.aborted){
     setRequests(current=>current.filter(item=>item.id!==id));
     setNotice(selected.decision==='allow'?'One-time read approved.':'Read denied.');
    }
   }
  }catch(e){
   if(!abort.signal.aborted){setError(e instanceof Error?e.message:'Approval request failed.');setRequests([]);setLoaded(false);}
  }finally{
   if(controller.current===abort){controller.current=null;setBusy(false);}
  }
 }
 return <section className="runtime-list" aria-label="Native read approvals">
  <div className="runtime-list-title"><strong>Native read approvals</strong><span>One-time · read-only</span></div>
  <p className="evidence-note">Review the exact file path before allowing a native agent to read it. Each decision requires administrator authentication.</p>
  {!available?<p className="evidence-note">Administrator authorization is not configured on this runtime.</p>:<>
   <div className="evidence-actions"><button disabled={busy||!!action} onClick={()=>{setError('');setAction({kind:'list'});}}>Review pending approvals</button></div>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   {loaded&&requests.length===0&&<div className="runtime-empty">No pending native read approvals.</div>}
   {requests.map(request=><article className="runtime-record" key={request.id}>
    <div style={{minWidth:0,overflowWrap:'anywhere'}}><strong>{request.agent} · workspace read</strong><p>{request.path}</p>
     <p>Expires {new Date(request.expiresAt).toLocaleTimeString()}</p></div>
    <div className="evidence-actions">
     <button disabled={busy||!!action} onClick={()=>setAction({kind:'decide',request,decision:'allow'})}>Allow read once</button>
     <button disabled={busy||!!action} onClick={()=>setAction({kind:'decide',request,decision:'deny'})}>Deny read</button>
    </div>
   </article>)}
  </>}
  {action&&<dialog ref={dialog} className="dialog-cover" aria-labelledby="native-approval-title"
   onCancel={event=>{event.preventDefault();setAction(null);}}>
   <form className="connect-dialog" onSubmit={event=>{
    event.preventDefault();
    const form=event.currentTarget;
    const token=new FormData(form).get('native-admin-token');
    form.reset();
    if(typeof token!=='string'||!token)return;
    const selected=action;setAction(null);void execute(selected,token);
   }}>
    <h2 id="native-approval-title">{action.kind==='list'?'Review pending native approvals':action.decision==='allow'?'Allow this read once?':'Deny this read?'}</h2>
    {action.kind==='decide'&&<p style={{overflowWrap:'anywhere'}}>{action.request.agent} requests read access to {action.request.path}</p>}
    <label htmlFor="native-admin-token">Local administrator token</label>
    <input id="native-admin-token" name="native-admin-token" type="password" autoComplete="off" spellCheck={false} required/>
    <div className="dialog-actions"><button type="button" onClick={()=>setAction(null)}>Cancel</button><button className="primary" type="submit">Confirm</button></div>
   </form>
  </dialog>}
 </section>;
}
