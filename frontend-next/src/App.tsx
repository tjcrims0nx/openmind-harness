import {useCallback,useLayoutEffect,useEffect,useRef,useState,type ReactNode,type FormEvent,type KeyboardEvent} from 'react';
import {MarkDownRenderer} from '@openuidev/react-ui';
import {Renderer} from '@openuidev/react-lang';
import {openuiLibrary} from '@openuidev/react-ui/genui-lib';
import {chatRequest,type ConversationMessage} from './chatContext';
import {readReply} from './readReply';
import {RuntimeView} from './RuntimeView';
import {ChatOrb} from './ComposerOrb';
import {FileLibrary,libraryMessage,type LocalFile,type AttachmentAPI} from './FileLibrary';
import {PythonAnalysis,pythonAnalysisApi} from './PythonAnalysis';

type TranscriptMessage=ConversationMessage;
type DesktopSnapshot={providerId:string;draft:string;history:TranscriptMessage[]};
type PrivacyState={enabled:boolean;restoreBlocked:boolean;revision:number;activeId:string;conversations:{id:string;title:string}[]};
type PrivacyAction='retry-restore'|'enable'|'disable'|'delete-all'|'new'|'open'|'delete';
type DesktopCheckpoint={
 read:()=>DesktopSnapshot|null;
 write:(snapshot:DesktopSnapshot,revision:number)=>boolean;
 privacy:()=>PrivacyState|null;
 changePrivacy:(action:PrivacyAction,id:string|null,revision:number)=>{privacy:PrivacyState;snapshot:DesktopSnapshot}|null;
};
function desktopCheckpoint():DesktopCheckpoint|undefined{
 return (window as Window & {omhDesktopChat?:DesktopCheckpoint}).omhDesktopChat;
}
function restoreDesktopChat():DesktopSnapshot|null{
 try{return desktopCheckpoint()?.read()??null;}catch{return null;}
}

function attachmentApi(){
 return (window as Window & {omhDesktopAttachments?:AttachmentAPI}).omhDesktopAttachments;
}
type Provider={id:string;label:string;model:string;available:boolean};
const MENU=['Chat','Workspace','Agents','Tasks','Memory','Workflows','Plugins','Logs','Schedules','Skills'] as const;

function sameOriginChat(){
 const host=window.location.hostname;
 return host==='127.0.0.1'||host==='localhost';
}

function AssistantReply({text,streaming,onCompose}:{text:string;streaming:boolean;onCompose:(value:string)=>void}){
 const source=text.trimStart().replace(/^`{3}(?:openui(?:-lang)?)?\s*\n/i,'').replace(/\n`{3}\s*$/,'');
 if(/^root\s*=/.test(source)){
  return <Renderer response={source} library={openuiLibrary} isStreaming={streaming}
    onAction={event=>onCompose(event.humanFriendlyMessage||'')}/>;
 }
 return <MarkDownRenderer textMarkdown={text}/>;
}

function Modal({title, onDismiss, children}: {title: string; onDismiss: () => void; children: ReactNode}) {
 const ref = useRef<HTMLDialogElement>(null);
 useLayoutEffect(() => {
  const dialog = ref.current!;
  dialog.showModal();
  return () => dialog.close();
 }, []);
 return <dialog ref={ref} className="dialog-cover" aria-labelledby={title}
   onCancel={event => { event.preventDefault(); onDismiss(); }}
   onMouseDown={event => { if (event.target === event.currentTarget) onDismiss(); }}>
   {children}
 </dialog>;
}

export function App(){
 const local=sameOriginChat();
 const nativeDesign=Boolean(desktopCheckpoint());
 const [restored]=useState(restoreDesktopChat);
 const [checkpointError,setCheckpointError]=useState(false);
 const [privacy,setPrivacy]=useState(()=>desktopCheckpoint()?.privacy()??null);
 const [privacyRequest,setPrivacyRequest]=useState<{action:PrivacyAction;id:string|null;text:string}|null>(null);
 const [token,setToken]=useState('');
 const [tokenDraft,setTokenDraft]=useState('');
 const [providers,setProviders]=useState<Provider[]>([]);
 const [providerId,setProviderId]=useState(restored?.providerId??'');
 const [draft,setDraft]=useState(restored?.draft??'');
 const [history,setHistory]=useState<TranscriptMessage[]>(restored?.history??[]);
 const attachments=attachmentApi();
 const pythonAnalysis=pythonAnalysisApi();
 const [files,setFiles]=useState<LocalFile[]>([]);
 const [chatFiles,setChatFiles]=useState<LocalFile[]>([]);
 const [sourceId,setSourceId]=useState<string>();
 const sharePending=useRef(false);
 const [approvingShare,setApprovingShare]=useState(false);
 const [fileNotice,setFileNotice]=useState('');
 const [picking,setPicking]=useState(false);
 const [savingFile,setSavingFile]=useState<string|null>(null);
 const fileEpoch=useRef(0);
 function resetAttachments(){
  fileEpoch.current++;
  setFiles([]);setChatFiles([]);setFileNotice('');
  void attachments?.clear().catch(()=>{});
 }
 async function pickAttachments(){
  if(!attachments||picking)return;
  const epoch=fileEpoch.current;
  setPicking(true);setFileNotice('');
  try{
   const result=await attachments.pick();
   if(epoch!==fileEpoch.current)return;
   if(result.files)setFiles(result.files);
   if(result.status==='limit')setFileNotice('Attach up to four files.');
   else if(result.status==='invalid')setFileNotice('Choose supported PDF, DOCX, XLSX, or text files up to 1 MiB each. No files were added.');
   else if(result.status==='denied'||result.status==='busy')setFileNotice('The file picker is unavailable.');
  }catch{if(epoch===fileEpoch.current)setFileNotice('The file picker is unavailable.');}
  finally{setPicking(false);}
 }
 async function saveAttachment(id:string){
  if(!attachments||savingFile)return;
  const epoch=fileEpoch.current;
  setSavingFile(id);setFileNotice('');
  try{
   const result=await attachments.save(id);
   if(epoch!==fileEpoch.current)return;
   if(result.status==='ok')setFileNotice('Extracted text saved in Settings → File Library.');
   else if(result.status!=='cancelled')setFileNotice(libraryMessage(result.status));
  }catch{if(epoch===fileEpoch.current)setFileNotice(libraryMessage('unavailable'));}
  finally{setSavingFile(null);}
 }
 async function removeAttachment(id:string){
  try{
   if(await attachments?.remove(id))setFiles(current=>current.filter(file=>file.id!==id));
   else setFileNotice('The file could not be removed.');
  }catch{setFileNotice('The file could not be removed.');}
 }
 const [busy,setBusy]=useState(false);
 const [waitingForReply,setWaitingForReply]=useState(false);
 const latestAssistant=nativeDesign&&!waitingForReply?history.reduce((latest,message,index)=>message.role==='assistant'?index:latest,-1):-1;
 useLayoutEffect(()=>{
  const checkpoint=desktopCheckpoint();
  // Keep the last stable transcript and pre-send draft during an in-flight
  // request. A renderer restart never resubmits a provider request.
  if(!checkpoint||!privacy||busy)return;
  try{setCheckpointError(!checkpoint.write({providerId,draft,history},privacy.revision));}
  catch{setCheckpointError(true);}
 },[providerId,draft,history,busy,privacy?.revision]);
 const [privacyError,setPrivacyError]=useState(false);
 const [notice,setNotice]=useState('Connect to load your configured models.');
 const [showConnect,setShowConnect]=useState(false);
 const [showSettings,setShowSettings]=useState(false);
 const nativeSettings=nativeDesign&&showSettings;
 const nativeSettingsHeading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{if(nativeSettings)nativeSettingsHeading.current?.focus();},[nativeSettings]);
 const [menu,setMenu]=useState(false);
 const [view,setView]=useState<(typeof MENU)[number]>('Chat');
 const menuToggle = useRef<HTMLButtonElement>(null);
 const navigation = useRef<HTMLElement>(null);
 useEffect(() => {
  if (!menu) return;
  navigation.current?.querySelector<HTMLButtonElement>('button.selected')?.focus();
  const dismiss = (event: globalThis.KeyboardEvent) => {
   if (event.key === 'Escape') {
    setMenu(false);
    menuToggle.current?.focus();
   }
  };
  document.addEventListener('keydown', dismiss);
  return () => document.removeEventListener('keydown', dismiss);
 }, [menu]);
 const thread=useRef<HTMLElement>(null);
 const followReply=useRef(true);
 const abort=useRef<AbortController|null>(null);
 const selected=providers.find(p=>p.id===providerId&&p.available);

 const api=useCallback(async (method:'GET'|'POST',body?:unknown,signal?:AbortSignal,update?:(text:string)=>void)=>{
  const headers:Record<string,string>={};
  if(update)headers.Accept='application/x-ndjson';
  if(!local){
   if(!token)throw new Error('Dashboard access token required.');
   headers.Authorization='Bearer '+token;
  }
  if(method==='POST'){
   headers['Content-Type']='application/json';
   if(local){
    const session=await fetch('/api/session',{signal});
    if(!session.ok)throw new Error('Local session is not available.');
    const payload=await session.json() as {csrf:string};
    headers['X-OMH-CSRF']=payload.csrf;
   }
  }
  const response=await fetch('/api/chat',{method,headers,body:body?JSON.stringify(body):undefined,signal});
  if(response.ok && update && response.headers.get('content-type')?.startsWith('application/x-ndjson'))
   return await readReply(response,update) as Record<string,unknown>;
  const data=await response.json().catch(()=>({})) as Record<string,unknown>;
  if(!response.ok)throw new Error(typeof data.error==='string'?data.error:'Chat request failed (HTTP '+response.status+')');
  return data;
 },[local,token]);

 const providerLookup=useRef<AbortController|null>(null);
 const refreshProviders=useCallback(async()=>{
  providerLookup.current?.abort();
  const lookup=new AbortController();
  providerLookup.current=lookup;
  try{
   const data=await api('GET',undefined,lookup.signal);
   if(lookup.signal.aborted)return;
   if(!Array.isArray(data.providers))throw Error('Invalid provider list.');
   const list=data.providers as Provider[];
   setProviders(list);
   const first=list.find(p=>p.available);
   setProviderId(current=>list.some(p=>p.id===current&&p.available)?current:'');
   setNotice(first?'Providers ready. Select the model you want to use.':'Set OMH_OLLAMA_MODEL for local chat, or configure a provider API key.');
   if(first)setShowConnect(false);
  }catch(error){
   if(lookup.signal.aborted)return;
   // Suspend sending until discovery succeeds. Keep the selection for a retry.
   setProviders([]);
   const message=error instanceof Error?error.message:'Connection failed';
   setNotice(message);
   if(!local)setShowConnect(true);
  }
 },[api,local]);
 useEffect(()=>{
  void refreshProviders();
  return ()=>providerLookup.current?.abort();
 },[refreshProviders]);
 useLayoutEffect(()=>{
  const log=thread.current;
  if(log && followReply.current)log.scrollTop=log.scrollHeight;
 },[history,busy,view,waitingForReply,showSettings]);
 useEffect(()=>()=>abort.current?.abort(),[]);

 async function submit(event:FormEvent){
  event.preventDefault();
  const content=draft.trim();
  if(!content||!selected||busy||sharePending.current)return;
  let outbound=content;
  let sourceIds:string[]|undefined;
  if(chatFiles.length){
   if(!attachments)return;
   const epoch=fileEpoch.current;
   sharePending.current=true;setApprovingShare(true);
   try{
    const result=await attachments.approveSend({ids:chatFiles.map(file=>file.id),draft:content,provider:selected.id});
    if(epoch!==fileEpoch.current)return;
    if(result.status==='cancelled'){setNotice('Not sent. Your draft and attachments are unchanged.');return;}
    if(result.status!=='ok'||typeof result.content!=='string'){setNotice(libraryMessage(result.status));return;}
    outbound=result.content;
    sourceIds=chatFiles.map(file=>file.id);
    // Approved excerpts are single-use and never become transcript messages.
    setChatFiles([]);
   }catch{if(epoch===fileEpoch.current)setNotice(libraryMessage('unavailable'));return;}
   finally{sharePending.current=false;setApprovingShare(false);}
  }
  followReply.current=true;
  const requestedProvider=selected.id;
  const userMessage:TranscriptMessage={role:'user',content,...(sourceIds?{localOnly:true}:{})};
  const input:TranscriptMessage[]=[...history,userMessage];
  const requestMessages:TranscriptMessage[]=[...history,{role:'user',content:outbound}];
  const assistantMessage=(text:string):TranscriptMessage=>({role:'assistant',content:text,...(sourceIds?{localOnly:true,sourceIds}:{})});
  setBusy(true);
  if(nativeDesign)setWaitingForReply(true);
  setDraft('');
  setHistory(input);
  setNotice(nativeDesign?'':'Contacting '+selected.label+'…');
  const controller=new AbortController();abort.current=controller;
  let partialText='';
  try{
   const result=await api('POST',chatRequest(requestedProvider,requestMessages),controller.signal,text=>{
    partialText=text;
    if(nativeDesign&&text.trim())setWaitingForReply(false);
    setHistory([...input,assistantMessage(text)]);
   });
   if(typeof result.text!=='string'||!result.text.trim())throw new Error('Model returned an empty answer.');
   setHistory([...input,assistantMessage(result.text)]);
   setNotice('Response from '+selected.label+' · '+(typeof result.model==='string'?result.model:selected.model));
  }catch(error){
   if(partialText && !controller.signal.aborted){
    setHistory([...history,{...userMessage,incomplete:true},
     {...assistantMessage(partialText),incomplete:true}]);
   }else{
    setHistory(history);
   }
   setDraft(current=>current || content);
   setNotice(controller.signal.aborted?'Reply stopped.':error instanceof Error?error.message:'Request failed.');
  }finally{setBusy(false);if(nativeDesign)setWaitingForReply(false);abort.current=null;}
 }

 function keyDown(event:KeyboardEvent<HTMLTextAreaElement>){
  if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();event.currentTarget.form?.requestSubmit();}
 }

 function connectWorkspace(){
  const nextToken=tokenDraft.trim();
  if(!local && nextToken!==token){
   setProviders([]);
   setProviderId('');
   setToken(nextToken);
  }else{
   void refreshProviders();
  }
  setShowConnect(false);
 }

 function applyPrivacy(action:PrivacyAction,id:string|null=null){
  const api=desktopCheckpoint();
  if(!api||!privacy||busy||sharePending.current)return false;
  try{
   const result=api.changePrivacy(action,id,privacy.revision);
   if(!result){setPrivacyError(true);setNotice('Chat storage could not be changed. Nothing was confirmed.');return false;}
   if(action!=='enable')resetAttachments();
   setPrivacy(result.privacy);
   setProviderId(result.snapshot.providerId);setHistory(result.snapshot.history);setDraft(result.snapshot.draft);
   setPrivacyRequest(null);setPrivacyError(false);
   if(action==='retry-restore')setNotice('Saved chats and draft loaded.');
   return true;
  }catch{setPrivacyError(true);return false;}
 }
 function changeProvider(id:string){
  if(sharePending.current)return;
  if(privacy?.enabled&&!applyPrivacy('new'))return;
  if(!privacy?.enabled)resetAttachments();
  setProviderId(id);setHistory([]);setDraft('');setNotice('New conversation.');
 }
 function newChat(){
  if(sharePending.current)return;
  if(privacy?.enabled&&!applyPrivacy('new'))return;
  if(!privacy?.enabled)resetAttachments();
  setHistory([]);setDraft('');setNotice('New conversation.');
 }
 function askPrivacy(action:PrivacyAction,text:string,id:string|null=null){
  setPrivacyError(false);setPrivacyRequest({action,id,text});
 }
 function openSettings(){
  setSourceId(undefined);
  setPrivacy(desktopCheckpoint()?.privacy()??null);
  setPrivacyRequest(null);setPrivacyError(false);setShowSettings(true);
 }
 function selectView(next:(typeof MENU)[number]){if(nativeDesign)setShowSettings(false);setView(next);setMenu(false);if(menu)menuToggle.current?.focus();}

 const settingsControls=<>
      <p>Providers are configured on your OMH runtime, never in this browser. Keys stay on your server.</p>
      {privacy&&<section aria-label="Chat privacy">
       <h3>Chat privacy</h3>
       <p>{privacy.restoreBlocked?'Saved chats could not be loaded. Changes in this window are kept in memory.':privacy.enabled?'Encrypted saving is on. Chats and drafts are stored locally on this desktop.':'Saving is off. Chats and drafts are only kept while this app is running.'}</p>
       {privacy.restoreBlocked?<button data-chat-privacy="retry-restore" disabled={busy} onClick={()=>askPrivacy('retry-restore',history.length||draft?'Load the saved chats and replace the conversation and draft in this window?':'Retry loading the encrypted chats and draft from this desktop?')}>Retry loading saved chats</button>
        :!privacy.enabled?<button data-chat-privacy="enable" disabled={busy} onClick={()=>askPrivacy('enable','Save the current and future chats and drafts encrypted on this desktop? Enabling replaces any old checkpoint that had no consent record.')}>Enable encrypted saving</button>
        :<button data-chat-privacy="disable" disabled={busy} onClick={()=>askPrivacy('disable','Turn off saving and delete saved chats and drafts from this desktop?')}>Turn off saving</button>}
       <button data-chat-privacy="delete-all" disabled={busy} onClick={()=>askPrivacy('delete-all','Delete all chats and drafts from this desktop? Provider credentials are kept.')}>Delete all chats and drafts</button>
       {privacy.conversations.length>0&&<ul aria-label="Saved conversations">
        {privacy.conversations.map(chat=><li key={chat.id}><span>{chat.title}</span>{' '}
         {chat.id!==privacy.activeId&&<button disabled={busy} onClick={()=>{if(applyPrivacy('open',chat.id)){setShowSettings(false);if(nativeDesign)setView('Chat');}}} aria-label={'Open '+chat.title}>Open</button>}
         <button disabled={busy} onClick={()=>askPrivacy('delete','Delete this saved conversation and its draft?',chat.id)} aria-label={'Delete '+chat.title}>Delete</button>
        </li>)}
       </ul>}
       {privacyRequest&&<div role="group" aria-label="Confirm chat privacy change">
        <p>{privacyRequest.text}</p>
        <button data-chat-privacy="confirm" disabled={busy} onClick={()=>applyPrivacy(privacyRequest.action,privacyRequest.id)}>Confirm</button>
        <button onClick={()=>setPrivacyRequest(null)}>Cancel</button>
       </div>}
       {privacyError&&<p role="alert">Could not change chat storage. Check secure storage and file permissions.</p>}
      </section>}
      <section aria-labelledby="native-providers-title"><h3 id="native-providers-title">Providers</h3>
      {providers.length===0?<p>No providers loaded yet. Connect to load your configured models.</p>:<ul className="settings-providers">
        {providers.map(p=><li key={p.id}><strong>{p.label}</strong><span>{p.model}</span><em>{p.available?'Configured':p.id==='ollama'?'Set OMH_OLLAMA_MODEL':'Needs API key'}</em></li>)}
      </ul>}
      </section>
      {!local&&<><h3>Access token</h3><p>{token?'A dashboard access token is set for this tab.':'No dashboard access token set for this tab.'}</p>
      <div className="dialog-actions"><button onClick={()=>{setShowSettings(false);setShowConnect(true);setTokenDraft('');}}>Enter access token</button></div></>}
 </>;
 return <div className={'omh-shell'+(nativeDesign?' native-design':'')}>
  <aside id="workspace-navigation" ref={navigation} className={'sidebar'+(menu?' expanded':'')}>
   <div className="brand"><img src="/app-icon.webp" alt="OpenMind Harness"/><div><strong>OMH</strong><span>OPENMIND HARNESS</span></div></div>
   <div className="sidebar-label">WORKSPACE</div>
   <nav aria-label="Main navigation">
    {MENU.map((item,index)=><button key={item} className={!nativeSettings&&view===item?'selected':''} onClick={()=>selectView(item)}>
      <span className="nav-symbol" aria-hidden>{['◇','▣','♙','☷','▤','⎇','⬡','≋','◷','✦'][index]}</span>{item}
    </button>)}
   </nav>
   <div className="sidebar-foot"><span className="small-dot"/> Local-first runtime<br/><small>Providers remain under your control.</small></div>
  </aside>
  {menu&&<button className="nav-backdrop" aria-label="Close navigation" onClick={()=>setMenu(false)}/>}
  <div className="stage">
   <header className="app-header"><div className="header-left">
    <button ref={menuToggle} className="menu-toggle" aria-controls="workspace-navigation" aria-label="Toggle navigation" aria-expanded={menu} onClick={()=>setMenu(!menu)}>{nativeDesign?<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"><path d="M4 7h16M4 12h16M4 17h16"/></svg>:'☰'}</button>
    <img src="/app-icon.webp" alt="" className="header-logo"/>
    <strong>OpenMind Harness</strong><span className="divider">/</span><span>{nativeSettings?'Settings':view}</span>
   </div><div className="header-right"><span className="status"><span className={'small-dot'+(selected?' connected':'')}/>{selected?'Model ready':'Not connected'}</span>
   <button onClick={openSettings} className="settings-button settings-gear" aria-label="Settings" title="Settings" aria-current={nativeSettings?'page':undefined}>{nativeDesign?<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round"><path d="M5 6h14M5 12h14M5 18h14"/><circle cx="9" cy="6" r="2" fill="var(--preview-base)"/><circle cx="15" cy="12" r="2" fill="var(--preview-base)"/><circle cx="10" cy="18" r="2" fill="var(--preview-base)"/></svg>:'⚙'}</button>
   <button onClick={()=>{setShowConnect(true);setTokenDraft('');}} className="settings-button">Connect</button></div></header>
   {nativeSettings?<main className="web-settings native-settings" aria-labelledby="native-settings-title">
    <div className="web-settings-inner">
     <div className="web-settings-heading">
      <div><span className="eyebrow">WORKSPACE</span><h1 id="native-settings-title" ref={nativeSettingsHeading} tabIndex={-1}>Settings</h1></div>
      <button type="button" aria-label="Close" onClick={()=>setShowSettings(false)}>Back to {view.toLowerCase()}</button>
     </div>
     {settingsControls}
     {attachments&&<FileLibrary api={attachments} sourceId={sourceId} attachedIds={new Set(chatFiles.map(file=>file.id))} canAttach={!busy&&!approvingShare&&chatFiles.length<3}
      onAttach={file=>{
       setChatFiles(files=>files.length>=3||files.some(existing=>existing.id===file.id)?files:[...files,file]);
       setShowSettings(false);setView('Chat');
       setNotice('Library document attached. You’ll approve any sharing when you send.');
      }}/>}
     {pythonAnalysis&&<PythonAnalysis api={pythonAnalysis}/>}
     <section aria-labelledby="native-workspace-title">
      <h3 id="native-workspace-title">Workspace</h3>
      <p>View local workspace information and runtime controls.</p>
      <button type="button" onClick={()=>selectView('Workspace')}>Open Workspace</button>
     </section>
     <section aria-labelledby="native-mcp-title">
      <h3 id="native-mcp-title">MCP</h3>
      <p>Manage the local read-only evidence bridge in Plugins. Existing approvals still apply.</p>
      <button type="button" onClick={()=>selectView('Plugins')}>Open MCP in Plugins</button>
     </section>
     <button type="button" className="primary" onClick={()=>setShowSettings(false)}>Done</button>
    </div>
   </main>:view==='Chat'?<main className="chat-layout">
    <div className="chat-top">
     <div>{!nativeDesign&&<span className="eyebrow">UNIVERSAL AI WORKSPACE</span>}<h1>Chat</h1></div>
     <div className="model-controls"><label className={nativeDesign?'sr-only':undefined} htmlFor="chat-provider">Model</label>
       <select id="chat-provider" value={providerId} onChange={e=>changeProvider(e.target.value)} disabled={busy||approvingShare}>
        <option value="">Choose a provider</option>
        {providers.map(p=><option key={p.id} value={p.id} disabled={!p.available}>{p.label}{!p.available?(p.id==='ollama'?' · configure local model':' · configure key'):''}</option>)}
       </select>
       <button onClick={newChat} disabled={busy||approvingShare} title="New chat">+ New</button>
     </div>
    </div>
    <section className="conversation" ref={thread} onScroll={event=>{
     const log=event.currentTarget;
     followReply.current=log.scrollHeight-log.clientHeight-log.scrollTop<=8;
    }} role="log" aria-live="polite" aria-label="Conversation">
     {history.length===0?<div className="empty-state">
       <img src="/app-icon.webp" alt="OMH hexagon" className="hero-logo"/>
       <h2>What can I help you build?</h2>
       <p>Start a conversation with your chosen AI model.</p>
       <div className="suggestions">{['Plan a project','Review some code','Explain a concept'].map(x=><button key={x} onClick={()=>setDraft(x)}>{x}{nativeDesign&&<svg className="suggestion-arrow" aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15"><path d="M3 9 9 3M4 3h5v5"/></svg>}</button>)}</div>
     </div>:<div className="messages">{history.map((m,i)=><article className={'message '+m.role} key={i}>
       <span className={nativeDesign&&m.role==='assistant'?'message-role assistant-byline':'message-role'}>
        {nativeDesign&&m.role==='assistant'&&<ChatOrb variant="purple" drifting={i===latestAssistant}/>}{m.role==='user'?'YOU':(selected?.label??'ASSISTANT').toUpperCase()}
       </span>
       {m.localOnly&&m.role==='assistant'&&<span className="message-role">Document turn · not included in future provider context</span>}
       {m.incomplete&&m.role==='assistant'&&<span className="message-role">Incomplete reply</span>}
       {attachments&&m.sourceIds?.length&&<div className="message-sources" aria-label="Approved document sources">
        <span>Sources shared:</span>{m.sourceIds.map((id,index)=><button type="button" key={id} onClick={()=>{openSettings();setSourceId(id);}}>Document {index+1}</button>)}
       </div>}
       <div>{m.role==='assistant'?<AssistantReply text={m.content} streaming={Boolean(m.incomplete)||(busy&&i===history.length-1)} onCompose={setDraft}/>:<p>{m.content}</p>}</div>
      </article>)}</div>}
     {busy&&nativeDesign&&waitingForReply&&<div className="messages">
      <div className="message assistant assistant-waiting" role="status">
       <span className="message-role assistant-byline"><ChatOrb variant="purple" active/>{(selected?.label??'ASSISTANT').toUpperCase()}</span>
       <span className="sr-only">Thinking…</span>
      </div>
     </div>}
     {busy&&!nativeDesign&&<div className="typing" role="status"><span className="pulse"/> Working on your reply…</div>}
    </section>
    <div className="chat-bottom">
     <p className="notice" role="status">{notice}</p>
     <form className="composer" data-native-design={nativeDesign?'true':undefined} aria-busy={nativeDesign?busy:undefined} onSubmit={submit}>
       <div className={nativeDesign?'liquid-compose-input':undefined}>
        {nativeDesign&&<ChatOrb variant="black"/>}
        <label htmlFor="message" className="sr-only">Send a message</label>
        <textarea id="message" value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={keyDown} readOnly={approvingShare} rows={2} maxLength={8000} placeholder="Message OpenMind Harness…" />
       </div>
       {attachments&&(files.length>0||fileNotice)&&<div className="composer-attachments">
        {files.length>0&&<ul aria-label="Attached local files">{files.map(file=>
         <li key={file.id}><bdi title={file.name}>{file.name}</bdi><span>{Math.ceil(file.size/1024)} KB</span>
          <button type="button" disabled={picking||Boolean(savingFile)} onClick={()=>void saveAttachment(file.id)} aria-label={`Save ${file.name} locally`}>Save</button>
          <button type="button" disabled={picking||Boolean(savingFile)} onClick={()=>void removeAttachment(file.id)} aria-label={`Remove ${file.name}`}>×</button>
         </li>)}</ul>}
        {files.length>0&&<span className="sr-only">Files stay in this window and are not sent with messages.</span>}
        {fileNotice&&<p role="alert">{fileNotice}</p>}
       </div>}
       {chatFiles.length>0&&<div className="composer-attachments">
        <ul aria-label="Library documents for this message">{chatFiles.map(file=><li key={file.id}>
         <bdi title={file.name}>{file.name}</bdi>
         <button type="button" disabled={approvingShare} aria-label={`Detach ${file.name} from message`} onClick={()=>setChatFiles(files=>files.filter(item=>item.id!==file.id))}>×</button>
        </li>)}</ul>
        <span className="sr-only">Only approved excerpts are shared, for this message only.</span>
       </div>}
       <div className="compose-row">
        {attachments&&<>
         <button className="attach-trigger" type="button" aria-describedby="attachment-scope" title="Attach local files (not sent to providers)" disabled={busy||picking||Boolean(savingFile)||files.length>=4} onClick={()=>void pickAttachments()}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m8 12 5.8-5.8a3 3 0 0 1 4.2 4.3l-8 8a5 5 0 0 1-7.1-7.1L11 3.3m4.3 4.3-6.4 6.5"/></svg>
          Attach files
         </button>
         <span id="attachment-scope" className="sr-only">Files stay local and are not sent with messages.</span>
        </>}
        <span className={attachments?'attachment-provider':undefined}>{nativeDesign?(selected?.label??'Select a provider'):(selected?selected.model:'Select a provider to begin')+' · Shift+Enter for a new line'}</span>
        {busy?<button type="button" onClick={event=>{event.preventDefault();abort.current?.abort();}}>Stop</button>:
       <button type="submit" disabled={!selected||!draft.trim()||approvingShare}>Send ↑</button>}</div>
     </form>
     <div className="privacy-note">Keys stay on your server. Messages are sent only to the provider you select.</div>
     {privacy?.restoreBlocked&&<p role="alert">Saved chats could not be loaded. Open Settings to retry.</p>}
     {checkpointError&&<p role="alert">Chat recovery checkpoint unavailable. Recent text may not survive a renderer restart.</p>}
    </div>
   </main>:<RuntimeView view={view} token={token} local={local} onConnect={()=>setShowConnect(true)}/>}
  </div>
  {showConnect&&<Modal title="connect-title" onDismiss={()=>setShowConnect(false)}>
    <section className="connect-dialog">
      <button className="close-dialog" aria-label="Close" onClick={()=>setShowConnect(false)}>×</button>
      <img src="/app-icon.webp" alt="" width="44" height="44"/>
      <h2 id="connect-title">Connect your workspace</h2>
      <p>{local?'This local OMH session reads credentials from the server environment.':'Enter your dashboard access token. This is not your provider API key and is kept only in this browser tab.'}</p>
      {!local&&<><label htmlFor="access-token">Dashboard access token</label><input id="access-token" type="password" autoComplete="off" value={tokenDraft} onChange={e=>setTokenDraft(e.target.value)} placeholder="Paste OMH_WEB_ACCESS_TOKEN"/></>}
      <div className="dialog-actions"><button onClick={()=>setShowConnect(false)}>Cancel</button>
       <button className="primary" onClick={connectWorkspace}>{local?'Refresh providers':'Connect'}</button></div>
    </section>
   </Modal>}
  {showSettings&&!nativeDesign&&<Modal title="settings-title" onDismiss={()=>setShowSettings(false)}>
    <section className="connect-dialog settings-dialog">
      <button className="close-dialog" aria-label="Close" onClick={()=>setShowSettings(false)}>×</button>
      <h2 id="settings-title">Settings</h2>
      {settingsControls}
      <div className="dialog-actions"><button className="primary" onClick={()=>setShowSettings(false)}>Done</button></div>
    </section>
   </Modal>}
 </div>;
}
