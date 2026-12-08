import {useEffect,useLayoutEffect,useRef,useState} from 'react';

type Request={id:string;binding:string;agent:string;name:'workspace_read'|'workspace_create';content?:string;path:string;expiresAt:number;decision:'pending'};
type Decision='allow'|'deny';
function validRequest(value:unknown,create:boolean):value is Request{
 if(!value||typeof value!=='object')return false;
 const r=value as Record<string,unknown>;
 return typeof r.id==='string'&&typeof r.binding==='string'&&/^[a-f0-9]{64}$/.test(r.binding)&&
  (create?r.agent==='implementer'&&r.name==='workspace_create'&&typeof r.content==='string'&&new TextEncoder().encode(r.content).length<=32000:
   typeof r.agent==='string'&&['planner','reviewer','tester','implementer'].includes(r.agent)&&r.name==='workspace_read'&&!Object.hasOwn(r,'content'))&&
  typeof r.path==='string'&&r.path.length<=512&&typeof r.expiresAt==='number'&&Number.isFinite(r.expiresAt)&&r.decision==='pending';
}
// Escape invisible characters (including bidi controls) instead of rendering
// model-proposed text as HTML or letting it visually reorder the review.
function exactText(content:string){
 return JSON.stringify(content).replace(/[^\x20-\x7e]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
async function post(create:boolean,route:'list'|'decide',body:unknown,token:string,signal:AbortSignal){
 const session=await fetch('/api/session',{signal,cache:'no-store'});
 if(!session.ok)throw Error('Local session unavailable.');
 const {csrf}=await session.json() as {csrf:string};
 const response=await fetch('/api/native/'+(create?'create-approvals':'approvals')+'/'+route,{method:'POST',headers:{
  'Content-Type':'application/json','X-OMH-CSRF':csrf,'X-OMH-Admin-Token':token},
  body:JSON.stringify(body),signal,cache:'no-store'});
 if(!response.ok)throw Error(response.status===403?'Administrator authorization required.':response.status===409?
  'Request expired or was already decided. Refresh approvals.':'Approval request failed (HTTP '+response.status+').');
 return response.json();
}
export function NativeApprovals({available,create=false}:{available:boolean;create?:boolean}){
 const operation=create?'create':'read';
 const heading=create?'Native file creation approvals':'Native read approvals';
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
    const payload=await post(create,'list',{},token,signal) as {requests?:unknown};
    if(!Array.isArray(payload.requests)||!payload.requests.every(value=>validRequest(value,create)))throw Error('Invalid approval list.');
    if(!abort.signal.aborted){setRequests(payload.requests);setLoaded(true);}
   }else{
    const {id,binding}=selected.request;
    const payload=await post(create,'decide',{id,binding,decision:selected.decision},token,signal) as {accepted?:boolean};
    if(payload.accepted!==true)throw Error('Approval decision not acknowledged.');
    if(!abort.signal.aborted){
     setRequests(current=>current.filter(item=>item.id!==id));
     setNotice(selected.decision==='allow'?(create?'One-time file creation approved.':'One-time read approved.'):(create?'File creation denied.':'Read denied.'));
    }
   }
  }catch(e){
   if(!abort.signal.aborted){setError(e instanceof Error?e.message:'Approval request failed.');setRequests([]);setLoaded(false);}
  }finally{
   if(controller.current===abort){controller.current=null;setBusy(false);}
  }
 }
 return <section className="runtime-list" aria-label={heading}>
  <div className="runtime-list-title"><strong>{heading}</strong><span>One-time · {create?'new files only':'read-only'}</span></div>
  <p className="evidence-note">{create?'Review the exact path and complete escaped text before creating a new file. Existing files cannot be replaced.':'Review the exact file path before allowing a native agent to read it.'} Each decision requires administrator authentication.</p>
  {!available?<p className="evidence-note">Administrator authorization is not configured on this runtime.</p>:<>
   <div className="evidence-actions"><button disabled={busy||!!action} onClick={()=>{setError('');setAction({kind:'list'});}}>{create?'Review pending file creations':'Review pending approvals'}</button></div>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   {loaded&&requests.length===0&&<div className="runtime-empty">{create?'No pending native file creations.':'No pending native read approvals.'}</div>}
   {requests.map(request=><article className="runtime-record" key={request.id}>
    <div style={{minWidth:0,overflowWrap:'anywhere'}}><strong>{request.agent} · workspace {operation}</strong><p>{request.path}</p>
     {create&&<p>{new TextEncoder().encode(request.content??'').length} bytes · review complete text in confirmation</p>}
     <p>Expires {new Date(request.expiresAt).toLocaleTimeString()}</p></div>
    <div className="evidence-actions">
     <button disabled={busy||!!action} onClick={()=>setAction({kind:'decide',request,decision:'allow'})}>{create?'Allow creation once':'Allow read once'}</button>
     <button disabled={busy||!!action} onClick={()=>setAction({kind:'decide',request,decision:'deny'})}>{create?'Deny creation':'Deny read'}</button>
    </div>
   </article>)}
  </>}
  {action&&<dialog ref={dialog} className="dialog-cover" aria-labelledby={create?"native-create-approval-title":"native-approval-title"}
   onCancel={event=>{event.preventDefault();setAction(null);}}>
   <form className="connect-dialog" onSubmit={event=>{
    event.preventDefault();
    const form=event.currentTarget;
    const token=new FormData(form).get('native-admin-token');
    form.reset();
    if(typeof token!=='string'||!token)return;
    const selected=action;setAction(null);void execute(selected,token);
   }}>
    <h2 id={create?"native-create-approval-title":"native-approval-title"}>{action.kind==='list'?(create?'Review pending file creations':'Review pending native approvals'):action.decision==='allow'?(create?'Create this new file once?':'Allow this read once?'):(create?'Deny this file creation?':'Deny this read?')}</h2>
    {action.kind==='decide'&&<p style={{overflowWrap:'anywhere'}}>{action.request.agent} requests {create?'creation of':'read access to'} {action.request.path}</p>}
    {create&&action.kind==='decide'&&<><p>Exact proposed contents (JSON string; escaped whitespace and non-ASCII characters):</p><pre aria-label="Exact proposed file contents" tabIndex={0} style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'32vh',overflow:'auto',userSelect:'text'}}>{exactText(action.request.content??'')}</pre></>}
    <label htmlFor={create?'native-create-admin-token':'native-admin-token'}>Local administrator token</label>
    <input id={create?"native-create-admin-token":"native-admin-token"} name="native-admin-token" type="password" autoComplete="off" spellCheck={false} required/>
    <div className="dialog-actions"><button type="button" onClick={()=>setAction(null)}>Cancel</button><button className="primary" type="submit">Confirm</button></div>
   </form>
  </dialog>}
 </section>;
}
