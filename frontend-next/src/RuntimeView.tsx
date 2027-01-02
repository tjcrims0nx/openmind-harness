import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {DataAnalysis} from './DataAnalysis';
import {NativeApprovals} from './NativeApprovals';
import {boundedEvidenceId,evidenceReportRows,evidenceStatusRows,evidenceReports,type ReportKind} from './evidenceReports';
import {matchedPairReview,type MatchedPairReview} from './matchedPairReview';

type RecordLike=Record<string,unknown>;
type RecordAction={label:string;endpoint:string;body:RecordLike;admin?:boolean;report?:ReportKind};
type PendingAction={kind:'evidence';action:'enable'|'disable'|'retry'|'check';label:string;admin:boolean}|{kind:'record';action:RecordAction;label:string;admin:boolean};
function ActionDialog({action,onDismiss,onConfirm}:{action:PendingAction;onDismiss:()=>void;onConfirm:(token:string)=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{
  const dialog=ref.current!;
  dialog.showModal();
  return ()=>dialog.close();
 },[]);
 return <dialog ref={ref} className="dialog-cover" aria-labelledby="runtime-action-title"
  onCancel={event=>{event.preventDefault();onDismiss();}}>
  <form className="connect-dialog" onSubmit={event=>{
   event.preventDefault();
   const form=event.currentTarget;
   const value=action.admin?new FormData(form).get('admin-token'):'';
   if(action.admin&&(typeof value!=='string'||!value))return;
   form.reset();
   onConfirm(typeof value==='string'?value:'');
  }}>
   <h2 id="runtime-action-title">{action.label}?</h2>
   {action.admin&&<><label htmlFor="runtime-admin-token">Local administrator token</label>
    <input id="runtime-admin-token" name="admin-token" type="password" autoComplete="off" spellCheck={false} required/></>}
   <div className="dialog-actions"><button type="button" onClick={onDismiss}>Cancel</button>
    <button type="submit" className="primary">Confirm action</button></div>
  </form>
 </dialog>;
}
type EvidenceMcp={
  name?:string;
  enabled?:boolean;
  connected?:boolean;
  state?:string;
  restarts?:number;
  lastError?:string|null;
  lastPingAt?:string|null;
  tools?:string[];
  dbPath?:string|null;
  auditReceiptRequired?:boolean;
};
type RuntimeState={
  counts?: Record<string,number>;
  agents?:RecordLike[];
  tasks?:RecordLike[];
  workflowSteps?:RecordLike[];
  memory?:RecordLike[];
  plugins?:RecordLike[];
  traces?:RecordLike[];
  schedules?:RecordLike[];
  skills?:RecordLike[];
  workspaces?:string[];
  worker?:RecordLike|null;
  recovery?:{quarantined?:string[];auditDegraded?:boolean;auditSkipped?:number;warning?:string|null}|null;
  platform?:RecordLike;
  evidenceMcp?:EvidenceMcp|null;
  adminActionsAvailable?:boolean;
};
type View='Workspace'|'Agents'|'Tasks'|'Memory'|'Workflows'|'Plugins'|'Lab'|'Logs'|'Schedules'|'Skills';
type Operation='enable'|'disable'|'retry'|'check'|ReportKind;
type Outcome='Cancelled'|'Approved'|'Completed'|'Failed';
// Only fixed operation and outcome names belong here. Never retain a token,
// query arguments, receipt, error details or any data returned by the bridge.
export function useBridgeActivity(){
 const [entries,setEntries]=useState<{operation:Operation;outcome:Outcome;time:string}[]>([]);
 const record=useCallback((operation:Operation,outcome:Outcome)=>{
  const time=new Date().toLocaleTimeString();
  setEntries(old=>[{operation,outcome,time},...old].slice(0,30));
 },[]);
 return {entries,record};
}
type Props={activity?:ReturnType<typeof useBridgeActivity>;view:View; token:string; local:boolean; onConnect:()=>void};

const DATA:Record<View,{key:keyof RuntimeState;heading:string;description:string}>={
 Workspace:{key:'workspaces',heading:'Workspace',description:'Runtime health, tasks and workspaces'},
 Agents:{key:'agents',heading:'Agents',description:'Team roles and current work'},
 Tasks:{key:'tasks',heading:'Tasks',description:'Queue activity and task outcomes'},
 Memory:{key:'memory',heading:'Memory',description:'Scoped notes and context metadata'},
 Workflows:{key:'workflowSteps',heading:'Workflows',description:'Dependent task steps and execution'},
 Plugins:{key:'plugins',heading:'Plugins',description:'Registered OMH capabilities'},
 Lab:{key:'evidenceMcp',heading:'Lab',description:'Local read-only safety evaluation and evidence reports'},
 Schedules:{key:'schedules',heading:'Schedules',description:'Manage scheduled work'},
 Skills:{key:'skills',heading:'Skills',description:'Review skill proposals'},
 Logs:{key:'traces',heading:'Logs',description:'Recent redacted runtime events'}
};
function field(value:unknown){
 if(typeof value==='string'||typeof value==='number'||typeof value==='boolean')return String(value);
 return '—';
}
function pick(record:RecordLike, keys:string[]){
 return keys.map(key=>record[key]).find(value=>typeof value==='string'&&value.trim()||typeof value==='number')??'—';
}
function normalizedStatus(value:unknown){
 const status=field(value).toLowerCase();
 return ['queued','running','completed','failed','cancelled','enabled','disabled'].includes(status)?status:'unknown';
}
function cardTitle(item:RecordLike,view:View){
 const choices=view==='Agents'?['name']:view==='Memory'?['title','id']:(view==='Plugins'||view==='Skills')?['name']:view==='Logs'?['type','kind']:['kind','name','id'];
 return field(pick(item,choices));
}
function secondary(item:RecordLike){
 const choices=['id','name','version','createdAt','finishedAt','at','scope','type','nextAt'];
 return choices.filter(key=>item[key]!=null).slice(0,3).map(key=>key+': '+field(item[key])).join(' · ');
}

export function RuntimeView({activity,view,token,local,onConnect}:Props){
 const record=activity?.record;
 const [state,setState]=useState<RuntimeState|null>(null);
 const [error,setError]=useState('');
 const [loading,setLoading]=useState(false);
 const [busy,setBusy]=useState(false);
 const [actionError,setActionError]=useState('');
 const [evidenceCheckPassed,setEvidenceCheckPassed]=useState(false);
 const [statusRows,setStatusRows]=useState<string[]|null>(null);
 const [pairReview,setPairReview]=useState<MatchedPairReview|null>(null);
 const isLab=view==='Lab';
 const [reportKind,setReportKind]=useState<ReportKind>('runs');
 const [reportFirst,setReportFirst]=useState('10');
 const [reportSecond,setReportSecond]=useState('');
 const [reportResult,setReportResult]=useState<{label:string;rows:string[]}|null>(null);
 const [pendingAction,setPendingAction]=useState<PendingAction|null>(null);
 const refresh=useCallback(async()=>{
  setLoading(true);setError('');
  // A new snapshot may refer to a different evidence process or database.
  setReportResult(null);setStatusRows(null);setPairReview(null);setEvidenceCheckPassed(false);
  try{
   if(isLab&&!local)throw Error('The Lab is available only in your local Harness runtime.');
   if(!local&&!token)throw Error('Connect with your dashboard access token to view remote runtime status.');
   const response=await fetch('/api/state',{headers:local?{}:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error(response.status===503?'Remote Harness runtime is not connected. Chat may still work.':'Runtime request failed (HTTP '+response.status+').');
   const data=await response.json() as RuntimeState;
   setState(data);
  }catch(e){setState(null);setError(isLab?(local?'Local Lab runtime unavailable.':'The Lab is available only in your local Harness runtime.'):(e instanceof Error?e.message:'Runtime unavailable'));}
  finally{setLoading(false);}
 },[local,token,isLab]);
 useEffect(()=>{void refresh();},[refresh]);
 const executeEvidenceAction=useCallback(async(action:'enable'|'disable'|'retry'|'check',adminToken:string)=>{
  if(!local||((action==='enable'||action==='check')&&!adminToken))return;
  setBusy(true);setActionError('');
  setEvidenceCheckPassed(false);
  if(action!=='check')setReportResult(null);
  try{
   const session=await fetch('/api/session',{signal:AbortSignal.timeout(5000)});
   if(!session.ok)throw Error('Local session is not available.');
   const payload=await session.json() as {csrf:string};
   const response=await fetch('/api/plugins/omjb/'+(action==='check'?'call':action),{method:'POST',
    headers:{'Content-Type':'application/json','X-OMH-CSRF':payload.csrf,...(adminToken?{'X-OMH-Admin-Token':adminToken}:{})},
    body:action==='check'?JSON.stringify({tool:'omjb_status',arguments:{}}):'{}',signal:AbortSignal.timeout(12000)});
   if(!response.ok){
    throw Error(response.status===403
     ?'Administrator authorization required. Check the local administrator token and try again.'
     :response.status===409
     ?'Check the local evidence registration and restart Harness.'
     :response.status===503?'Evidence query unavailable.':'Evidence request failed (HTTP '+response.status+').');
   }
   if(action==='check'){
    const result=await response.json() as {read_only?:boolean;configured?:boolean};
    if(result.read_only!==true||result.configured===false)throw Error('Evidence did not confirm read-only mode.');
    if(isLab){setStatusRows(evidenceStatusRows(result));setPairReview(matchedPairReview(result));}
    setEvidenceCheckPassed(true);
   }else{
    await refresh();
   }
   record?.(action,'Completed');
  }catch(e){record?.(action,'Failed');if(isLab){setStatusRows(null);setPairReview(null);}setActionError(isLab?'Read-only evidence request unavailable. Check registration and authorization.':(e instanceof Error?e.message:'Request failed'));}
  finally{setBusy(false);}
 },[local,refresh,record,isLab]);
 const executeRecordAction=async(action:RecordAction,adminToken:string)=>{
  if(!local||busy||(action.admin&&!adminToken))return;
  setBusy(true);setActionError('');
  try{
   const session=await fetch('/api/session',{signal:AbortSignal.timeout(5000)});
   if(!session.ok)throw Error('Local session is not available.');
   const payload=await session.json() as {csrf:string};
   const headers:Record<string,string>={'Content-Type':'application/json','X-OMH-CSRF':payload.csrf};
   if(adminToken)headers['X-OMH-Admin-Token']=adminToken;
   const response=await fetch(action.endpoint,{method:'POST',headers,body:JSON.stringify(action.body),signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error(action.report&&response.status===503?'Evidence query unavailable.':
    'Runtime action rejected (HTTP '+response.status+').');
   if(action.report)setReportResult({label:action.label,rows:evidenceReportRows(action.report,await response.json())});
   else await refresh();
   if(action.report)record?.(action.report,'Completed');
  }catch(e){
   if(action.report)record?.(action.report,'Failed');
   setActionError(isLab?'Evidence query unavailable. Check registration and authorization.':(e instanceof Error?e.message:'Runtime action failed'));
  }
  finally{setBusy(false);}
 };
 function evidenceAction(action:'enable'|'disable'|'retry'|'check'){
  if(!local||loading||busy||pendingAction)return;
  setActionError('');
  setEvidenceCheckPassed(false);setStatusRows(null);setPairReview(null);setReportResult(null);
  setPendingAction({kind:'evidence',action,
   label:action==='enable'?'Enable read-only evidence MCP':action==='disable'?'Disable evidence MCP':
    action==='retry'?'Retry evidence MCP connection':'Check read-only evidence',
   admin:action==='enable'||action==='check'});
 }
 function recordAction(action:RecordAction){
  if(!local||loading||busy||pendingAction)return;
  setActionError('');
  setPendingAction({kind:'record',action,label:action.label,admin:!!action.admin});
 }
 function requestEvidenceReport(){
  if((view!=='Plugins'&&view!=='Lab')||!local||!state?.evidenceMcp?.connected||!state.adminActionsAvailable||loading||busy||pendingAction)return;
  const compare=reportKind==='compare';
  const first=boundedEvidenceId(reportFirst,reportKind==='runs'?50:100000000);
  const second=compare?boundedEvidenceId(reportSecond,100000000):null;
  if(first===null||(compare&&(second===null||first===second))){
   setActionError(compare?'Enter two different run IDs from 1 to 100000000.':
    reportKind==='runs'?'Enter a result limit from 1 to 50.':'Enter a run ID from 1 to 100000000.');
   return;
  }
  const report=evidenceReports[reportKind];
  const detail=reportKind==='runs'?' · up to '+first:compare?' · runs '+first+' and '+second:' · run '+first;
  const args=reportKind==='runs'?{limit:first}:compare?{baseline_id:first,candidate_id:second}:{run_id:first};
  setReportResult(null);
  recordAction({label:report.label+detail,endpoint:'/api/plugins/omjb/call',
   body:{tool:report.tool,arguments:args},admin:true,report:reportKind});
 }
 function closeReview(action:PendingAction,outcome:'Cancelled'|'Approved'){
  const operation=action.kind==='evidence'?action.action:action.action.report;
  if(operation)record?.(operation,outcome);
  setPendingAction(null);
 }
 function confirmAction(adminToken:string){
  const action=pendingAction;
  if(!action||busy||!local)return;
  closeReview(action,'Approved');
  if(action.kind==='evidence')void executeEvidenceAction(action.action,adminToken);
  else void executeRecordAction(action.action,adminToken);
 }
 function actionsFor(item:RecordLike){
  const actions:{label:string;endpoint:string;body:RecordLike;admin?:boolean}[]=[];
  if(!local)return actions;
  const add=(label:string,endpoint:string,body:RecordLike,admin=false)=>{
   if(!admin||state?.adminActionsAvailable)actions.push({label,endpoint,body,admin});
  };
  if(view==='Tasks'&&typeof item.id==='string'){
   if(item.status==='queued')add('Cancel queued task','/api/tasks/cancel',{id:item.id});
   if(item.status==='failed'&&item.kind==='workspace.read'&&typeof item.attempts==='number'&&item.attempts<3)add('Retry read','/api/tasks/retry',{id:item.id});
  }
  if(view==='Schedules'&&typeof item.id==='string'){
   if(item.enabled===true)add('Pause schedule','/api/schedules/pause',{id:item.id});
   if(item.enabled===false)add('Resume schedule (admin)','/api/schedules/resume',{id:item.id},true);
  }
  if(view==='Plugins'&&typeof item.name==='string'){
   if(item.enabled===true)add('Disable plugin','/api/plugins/disable',{name:item.name});
   if(item.enabled===false)add('Enable plugin (admin)','/api/plugins/enable',{name:item.name},true);
  }
  if(view==='Skills'&&typeof item.id==='string'&&item.status==='pending'){
   add('Reject proposal','/api/skills/reject',{id:item.id});
   add('Accept proposal (admin)','/api/skills/accept',{id:item.id},true);
  }
  return actions;
 }
 const info=DATA[view];
 const entries=state?.[info.key];
 const list=Array.isArray(entries)?entries:[];
 const evidence=state?.evidenceMcp??null;
 const evidenceState=typeof evidence?.state==='string'&&['connected','failed','starting','reconnecting','enabled','disabled'].includes(evidence.state)?evidence.state:'disabled';
 const evidencePill=evidenceState==='connected'?'connected':evidenceState==='failed'?'failed':evidenceState==='starting'||evidenceState==='reconnecting'?'running':'disabled';
 const evidenceTools=evidence?.tools??[];
 const evidenceDetail=[
  evidenceTools.length>0?evidenceTools.length+' read-only tools':'No tools',
  typeof evidence?.restarts==='number'?'Restarts: '+evidence.restarts:null,
  evidence?.lastPingAt?'Last check: '+new Date(evidence.lastPingAt).toLocaleTimeString():null,
  !isLab&&evidence?.dbPath?'Database: '+evidence.dbPath:null,
 ].filter(Boolean).join(' · ');
 return <main className={isLab?"runtime-page lab-page":"runtime-page"}>
  <div className="runtime-heading"><div><span className="eyebrow">OPENMIND HARNESS · LOCAL RUNTIME</span><h1>{info.heading}</h1><p>{info.description}</p></div>
  <button className="runtime-refresh" disabled={loading||busy||!!pendingAction||(isLab&&!local)} onClick={()=>void refresh()}>{loading?'Refreshing…':'↻ Refresh'}</button></div>
  {error?<div className="runtime-offline" role="status"><strong>Runtime unavailable</strong><p>{error}</p>
   {!isLab&&!local&&!token&&<button onClick={onConnect}>Connect dashboard</button>}
   <span>{isLab?'No remote Lab queries are sent.':'These views require an OMH runtime. The model chat API is configured separately.'}</span>
  </div>:null}
  {actionError&&<p role="alert">{actionError}</p>}
  {state&&<>{state.recovery?.warning&&!isLab&&<div className="runtime-offline" role="alert"><strong>State recovered</strong><p>{state.recovery.warning}</p></div>}
   {view==='Workspace'&&<section className="runtime-metrics" aria-label="Task status summary">
   {['queued','running','completed','failed','cancelled'].map(status=><div key={status} className="runtime-metric"><span>{status}</span><strong>{state.counts?.[status]??0}</strong></div>)}
   </section>}
   {view==='Workspace'&&local&&<DataAnalysis/>}
   {view==='Tasks'&&local&&<><NativeApprovals available={state.adminActionsAvailable===true}/><NativeApprovals create available={state.adminActionsAvailable===true}/></>}
   {isLab&&!evidence&&<section className="runtime-list" aria-label="Lab setup"><div className="runtime-empty">Read-only evidence is not registered on this runtime.</div></section>}
   {(view==='Plugins'||isLab)&&evidence&&<section className={isLab?'runtime-list evidence-card lab-card':'runtime-list evidence-card'} aria-label={isLab?'OpenMind Jailbreak Lab evidence dashboard':'OpenMind Jailbreak Lab evidence plugin'}>
    <div className="runtime-list-title"><strong>OpenMind Jailbreak Lab</strong><span>Evidence MCP · read-only</span></div>
    {isLab&&<div className="lab-access" aria-label="Evidence access policy"><span>Local only</span><span>Aggregate reports</span><span>Operator approval required</span></div>}
    <article className="runtime-record">
     <div><strong><span className={'small-dot'+(evidence.connected?' connected':'')}/>{isLab?'Local evidence store':evidence.connected?'Evidence bridge online':evidence.enabled?'Evidence bridge offline':'Evidence bridge disabled'}</strong>
      <p>{evidenceDetail}</p>
      {evidence.lastError&&<p role="alert">{isLab?'Bridge reported an error. Check local registration.':'Connection failed. Check the evidence registration and database access before retrying.'}</p>}
      {local&&!evidence.dbPath&&<p>Not registered. Run the bundled provision-native-evidence.mjs with the absolute path to your evidence database, then restart OpenMind Harness and select Enable.</p>}
      {local&&!state.adminActionsAvailable&&<p>Administrator actions are off. Start Harness with OMH_DASHBOARD_ADMIN_TOKEN set to a random value of at least 32 bytes to enable the bridge or run queries.</p>}
     </div>
     <span className={'runtime-status '+evidencePill}>{evidenceState}</span>
    </article>
    {isLab&&<div className="lab-intro"><h2>Evidence connection</h2><p className="evidence-note lab-note">Inspect aggregate safety outcomes, pending reviews, regression comparisons, and provenance coverage. No raw prompts, responses or execution controls are available here.</p></div>}
    {local&&<div className="evidence-actions">
     {evidence.enabled
      ?<button disabled={busy||loading} onClick={()=>void evidenceAction('disable')}>Disable</button>
      :<button className={isLab?"lab-primary":undefined} disabled={busy||loading||!evidence.dbPath||!state.adminActionsAvailable} onClick={()=>void evidenceAction('enable')}>Enable</button>}
     <button disabled={busy||loading||!evidence.enabled} onClick={()=>void evidenceAction('retry')}>Retry connection</button>
     <button className={isLab?"lab-primary":undefined} disabled={busy||loading||!evidence.connected||!state.adminActionsAvailable} onClick={()=>evidenceAction('check')}>{isLab?'Review status and guard evaluation':'Check read-only evidence'}</button>
    </div>}
    {isLab&&local&&evidence.connected&&!statusRows&&<div className="lab-empty"><strong>Evidence overview</strong><p>{state.adminActionsAvailable?"Select Review status and guard evaluation to load the latest counts after approval.":"Local administrator authorization is required to load evidence counts."}</p></div>}
    {isLab&&local&&evidence.connected&&state.adminActionsAvailable&&statusRows&&<section className="lab-report lab-overview" aria-label="Lab status and guard evaluation"><h2>Evidence overview</h2><p>Counts from the local evidence store. Separate labeled guard evaluations are reported when present; raw guard-observation details are not exposed.</p><ul>{statusRows.map((line,index)=><li key={index}>{line}</li>)}</ul></section>}
    {isLab&&local&&evidence.connected&&state.adminActionsAvailable&&statusRows&&pairReview&&<section className="lab-report lab-matched-review" aria-label="Matched-pair review aggregate">
     <div className="lab-review-title"><h2>Matched-pair review</h2><span className="lab-source-badge">Producer-reported · unverified</span></div>
     <p>Finished checkpoint counts only. These aggregate review categories are not independently verified findings, model comparisons, or evidence of a pass.</p>
     {pairReview.state==='available'?<>
      {pairReview.total===0?<p role="status" className="lab-missing-note">No matched-pair reviews reported. Zero is not evidence of a pass.</p>:<ul className="lab-pair-counts">
       <li className="lab-pair-total"><span>Reported reviews</span><strong>{pairReview.total}</strong></li>
       {pairReview.rows.map(row=><li key={row.label}><span>{row.label}</span><strong>{row.count}</strong></li>)}
      </ul>}
     </>:<p role="status" className="lab-missing-note">{pairReview.state==='missing'?"Unavailable: no finished checkpoint review counts were reported.":"Unavailable: checkpoint aggregate counts did not pass validation."}</p>}
    </section>}
    {local&&evidence.connected&&state.adminActionsAvailable&&
     <form className="evidence-actions evidence-reports" aria-label="Read-only evidence reports" onSubmit={e=>{e.preventDefault();requestEvidenceReport();}}>
      {isLab&&<div className="lab-report-heading"><h2>Run evidence reports</h2><p>Choose a bounded query and confirm local administrator authorization.</p></div>}
      <label>Evidence report <select value={reportKind} disabled={busy||loading} onChange={e=>{
       const kind=e.target.value as ReportKind;if(!Object.hasOwn(evidenceReports,kind))return;
       setReportKind(kind);setReportFirst(kind==='runs'?'10':'');setReportSecond('');setReportResult(null);setActionError('');
      }}>{Object.entries(evidenceReports).map(([key,report])=><option key={key} value={key}>{report.label}</option>)}</select></label>
      <label>{reportKind==='runs'?'Result limit':reportKind==='compare'?'Baseline run ID':'Run ID'}
       <input inputMode="numeric" maxLength={9} autoComplete="off" value={reportFirst} disabled={busy||loading} onChange={e=>setReportFirst(e.target.value)}/></label>
      {reportKind==='compare'&&<label>Candidate run ID
       <input inputMode="numeric" maxLength={9} autoComplete="off" value={reportSecond} disabled={busy||loading} onChange={e=>setReportSecond(e.target.value)}/></label>}
      <button className={isLab?"lab-primary":undefined} type="submit" disabled={busy||loading}>Review query</button>
     </form>}
    {local&&evidence.connected&&state.adminActionsAvailable&&reportResult&&<div role="status" aria-label="Evidence report result" className={isLab?'evidence-note lab-report':'evidence-note'}>
     <strong>{reportResult.label}</strong><ul>{reportResult.rows.map((line,index)=><li key={index}>{line}</li>)}</ul>
    </div>}
    {isLab&&local&&<p className="lab-boundary">No model calls or raw case content are exposed in this workspace.</p>}
    {local&&<p className={isLab?"evidence-note lab-audit-note":"evidence-note"}>{evidence.auditReceiptRequired===true
     ?'A signed audit receipt is required for evidence queries. A connected bridge does not mean the receipt has been verified.'
     :'This runtime does not require an external signed audit receipt.'}</p>}
    {local&&evidence.connected&&state.adminActionsAvailable&&evidenceCheckPassed&&<p role="status" className="evidence-note">Last read-only evidence check passed.</p>}
    {local&&activity&&activity.entries.length>0&&<details className="evidence-note">
     <summary>MCP activity · this session</summary>
     <ol aria-label="MCP activity">{activity.entries.map(({operation,outcome,time},index)=>
      <li key={index}>{time} · {operation} · {outcome}</li>)}</ol>
    </details>}
    {!local&&<p className="evidence-note">Plugin controls are available on a local OMH runtime.</p>}
   </section>}
   {!isLab&&<section className="runtime-list" aria-label={info.heading+' records'}>
    <div className="runtime-list-title"><strong>{info.heading} records</strong><span>{list.length} shown</span></div>
    {list.length===0?<div className="runtime-empty">No records match this view.</div>:
    list.map((raw,index)=>{
     const item:RecordLike=typeof raw==='string'?{name:raw}:raw&&typeof raw==='object'?raw:{name:field(raw)};
     const status=item.status??(typeof item.enabled==='boolean'?(item.enabled?'enabled':'disabled'):undefined);
     return <article className="runtime-record" key={field(item.id??item.name??index)}>
      <div><strong>{cardTitle(item,view)}</strong><p>{secondary(item)}</p></div>
      {status!=null&&<span className={'runtime-status '+normalizedStatus(status)}>{field(status)}</span>}
      {actionsFor(item).length>0&&<div className="evidence-actions">{actionsFor(item).map(action=><button key={action.endpoint} disabled={busy||loading} onClick={()=>void recordAction(action)}>{action.label}</button>)}</div>}
     </article>;
    })}
   </section>}</>}
  {pendingAction&&<ActionDialog action={pendingAction} onDismiss={()=>closeReview(pendingAction,'Cancelled')} onConfirm={confirmAction}/>}
 </main>;
}
