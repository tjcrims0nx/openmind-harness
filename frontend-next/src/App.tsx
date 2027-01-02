import {ModelPicker,type ModelPreferences} from './ModelPicker';
import {CodingWorkspace} from './CodingWorkspace';
import {useCallback,useLayoutEffect,useEffect,useRef,useState,type ReactNode,type FormEvent,type KeyboardEvent} from 'react';
import {MarkDownRenderer} from '@openuidev/react-ui';
import {Renderer} from '@openuidev/react-lang';
import {openuiLibrary} from '@openuidev/react-ui/genui-lib';
import {chatRequest,type ChatMessage} from './chatContext';
import {readReply} from './readReply';
import {RuntimeView,useBridgeActivity} from './RuntimeView';
import {FileTools,FileChips} from './FileTools';
import {ReplyDownloads} from './ReplyDownloads';
import {limits,type LocalFile} from './chatFiles';
import {ChatOrb} from './ComposerOrb';
import {PythonAnalysis,canAnalyzeAttachment,pythonAnalysisApi} from './PythonAnalysis';
import {PersonalProviderSettings,type Profile,personalProvidersApi,type PersonalProvider,type PersonalSession} from './PersonalProviderSettings';
import {personalId,validPersonalModel,personalFailure} from './personalProviderValidation';

type TranscriptMessage=ChatMessage & {incomplete?:boolean};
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

type Provider={id:string;label:string;model:string;available:boolean;models?:string[];discovery?:boolean};
const MENU=['Chat','Workspace','Agents','Tasks','Memory','Workflows','Plugins','Lab','Logs','Schedules','Skills','Coding'] as const;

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
 const activity=useBridgeActivity();
 const [restored]=useState(restoreDesktopChat);
 const [checkpointError,setCheckpointError]=useState(false);
 const [privacy,setPrivacy]=useState(()=>desktopCheckpoint()?.privacy()??null);
 const [privacyRequest,setPrivacyRequest]=useState<{action:PrivacyAction;id:string|null;text:string}|null>(null);
 const [token,setToken]=useState('');
 const [tokenDraft,setTokenDraft]=useState('');
 const [providers,setProviders]=useState<Provider[]>([]);
 const [models,setModels]=useState<Record<string,string>>({});
 const personalApi=nativeDesign?personalProvidersApi():undefined;
 const [personalProviders,setPersonalProviders]=useState<PersonalProvider[]>([]);
 const [personalSessions,setPersonalSessions]=useState<Record<string,PersonalSession>>({});
 const [profiles,setProfiles]=useState<Profile[]>([]);
 const [chatQuery,setChatQuery]=useState('');
 const [pins,setPins]=useState<string[]>([]);
 const [runtimePreferences,setRuntimePreferences]=useState<Record<string,ModelPreferences>>({});
 // Old snapshots store a provider slot, not the recipient or account.
 // Require fresh consent before reusing any of their text with a new key.
 const [reviewRecipient,setReviewRecipient]=useState(false);
 const [personalWork,setPersonalWork]=useState(false);
 const personalPending=useRef(false);
 useEffect(()=>{
  if(!personalApi)return;
  let active=true;
  void personalApi.info().then(list=>{if(active)setPersonalProviders([...list,{id:'custom',label:'Custom endpoint',endpoint:'',approvedEndpoints:[],discovery:true}]);}).catch(()=>{if(active)setPersonalProviders([]);});
  return ()=>{active=false;};
 },[personalApi]);
 const [catalog,setCatalog]=useState<Record<string,{models?:string[];note:string;loading?:boolean}>>({});
 const catalogWork=useRef(new Map<string,AbortController>());
 const [providerId,setProviderId]=useState(restored?.providerId??'');
 const [draft,setDraft]=useState(restored?.draft??'');
 const [codingDraftRecipient,setCodingDraftRecipient]=useState<string|null>(null);
 const [codingChatGeneration,setCodingChatGeneration]=useState(0);
 const [history,setHistory]=useState<TranscriptMessage[]>(restored?.history??[]);
 const pythonAnalysis=pythonAnalysisApi();
 const [busy,setBusy]=useState(false);
 const [files,setFiles]=useState<LocalFile[]>([]);
 const [analysisInput,setAnalysisInput]=useState<LocalFile>();
 const [fileError,setFileError]=useState('');
 const [readingFiles,setReadingFiles]=useState(false);
 const [fileSession,setFileSession]=useState(0);
 function resetFiles(){setAnalysisInput(undefined);setFiles([]);setFileError('');setFileSession(n=>n+1);}
 const [waitingForReply,setWaitingForReply]=useState(false);
 const latestAssistant=nativeDesign&&!waitingForReply?history.reduce((latest,message,index)=>message.role==='assistant'?index:latest,-1):-1;
 useLayoutEffect(()=>{
  const checkpoint=desktopCheckpoint();
  // Keep the last stable transcript and pre-send draft during an in-flight
  // request. A renderer restart never resubmits a provider request.
  // A source-bearing coding conversation is session-only, even when ordinary
  // chat saving is enabled. Its recipient binding must never be lost on restore.
  if(!checkpoint||!privacy||busy||codingDraftRecipient!==null)return;
  try{setCheckpointError(!checkpoint.write({providerId,draft,history:history.map(({attachments,...m})=>attachments?.length?
   {...m,content:(m.content+'\n[Reattach to access: '+attachments.map(f=>f.name).join(', ')+']').trim()}:m)},privacy.revision));}
  catch{setCheckpointError(true);}
 },[providerId,draft,history,busy,privacy?.revision,codingDraftRecipient]);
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
 const personalSelected=personalProviders.find(p=>personalId(p.id)===providerId);
 const personalSession=personalSelected?personalSessions[personalSelected.id]:undefined;
 const managedSelected=providerId.startsWith('personal:')?undefined:providers.find(p=>p.id===providerId&&p.available);
 const selected=personalSelected?{id:providerId,label:personalSelected.label+' · Personal',model:personalSession?.model??'',available:!!personalSession}:managedSelected;
 const selectedModel=personalSelected?(personalSession?.model??''):managedSelected?(models[managedSelected.id]??managedSelected.model):'';
 const needsReview=Boolean(personalSession&&reviewRecipient);
 const modelReady=!needsReview && !personalWork && (personalSelected?!!personalSession&&validPersonalModel(selectedModel,personalSelected.id):!!managedSelected&&!!selectedModel&&(!managedSelected.models||managedSelected.models.includes(selectedModel)));
 async function configurePersonal(provider:string,endpoint:string,key:string){
  if(!personalApi||busy||personalPending.current)return false;
  personalPending.current=true;setPersonalWork(true);
  try{
   const connection=await personalApi.configure({provider,endpoint,key});
   if(typeof connection?.handle!=='string'||!connection.handle)return false;
   const session={handle:connection.handle,endpoint,model:'',models:[],note:'Checking models…'};
   if(providerId===personalId(provider)){
    setReviewRecipient(Boolean(history.length||draft||files.length));
   }
   setPersonalSessions(s=>({...s,[provider]:session}));
   await loadPersonalModels(provider,session);
   setNotice('Personal key connected. Select a model in Settings.');
   return true;
  }catch{return false;}
  finally{personalPending.current=false;setPersonalWork(false);}
 }
 async function discoverPersonal(provider:string){
  const session=personalSessions[provider];
  if(!personalApi||!session||busy||personalPending.current)return;
  personalPending.current=true;setPersonalWork(true);
  try{await loadPersonalModels(provider,session);}
  finally{personalPending.current=false;setPersonalWork(false);}
 }
 async function loadPersonalModels(provider:string,session:PersonalSession){
  if(!personalApi)return;
  try{
   const result=await personalApi.discover({provider,handle:session.handle});
   if(!Array.isArray(result.models)||result.models.some(id=>typeof id!=='string'||!validPersonalModel(id,provider)))throw Error();
   const listed=[...new Set(result.models)];
   setPersonalSessions(s=>s[provider]?.handle===session.handle?{...s,[provider]:{...s[provider],models:listed,partial:result.partial,note:listed.length?'Listed by provider'+(result.partial?' (partial list).':'.')+' Select a listed model or enter another exact ID.':'No models listed. Your selection is unchanged.'}}:s);
  }catch(error){setPersonalSessions(s=>s[provider]?.handle===session.handle?{...s,[provider]:{...s[provider],models:[],note:personalFailure(error,true)}}:s);}
 }
 async function forgetPersonal(provider:string){
  const session=personalSessions[provider];
  if(!personalApi||!session||busy||personalPending.current)return false;
  personalPending.current=true;setPersonalWork(true);
  // Suspend sending before requesting removal. Never fall back to runtime credentials.
  let forgotten=false;
  try{forgotten=await personalApi.forget({provider,handle:session.handle});return forgotten;}
  catch{return false;}
  finally{
   setPersonalSessions(s=>{const next={...s};delete next[provider];return next;});
   if(providerId===personalId(provider))setNotice(forgotten?'Personal key forgotten. Reconnect in Settings to continue.':'Personal connection suspended. Restart the app before reconnecting.');
   personalPending.current=false;setPersonalWork(false);
  }
 }
 function rememberPreferences(provider:string,handle:string,preferences:ModelPreferences){
  setPersonalSessions(s=>s[provider]?.handle===handle?{...s,[provider]:{...s[provider],preferences}}:s);
 }
 function choosePersonalModel(provider:string,model:string){
  if(busy||personalPending.current)return;
  setPersonalSessions(s=>s[provider]?{...s,[provider]:{...s[provider],model}}:s);
 }

 const api=useCallback(async (method:'GET'|'POST',body?:unknown,signal?:AbortSignal,update?:(text:string)=>void)=>{
  const headers:Record<string,string>={};
  if(update)headers.Accept='application/x-ndjson';
  if(!local){
   if(!token)throw new Error('Dashboard access token required.');
   headers.Authorization='Bearer '+token;
  }
  if(method==='POST'){
   headers['Content-Type']='application/json';
   if((body as ReturnType<typeof chatRequest>)?.messages?.some(m=>'attachments' in m))headers['X-OMH-Attachments']='1';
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

 // Managed catalogs remain restricted to the operator’s approved choices.
 async function discoverModels(p:Provider){
  if(!local||!p.available||!p.discovery)return;
  catalogWork.current.get(p.id)?.abort();
  const ctl=new AbortController();catalogWork.current.set(p.id,ctl);
  setCatalog(s=>({...s,[p.id]:{loading:true,note:'Checking this provider…'}}));
  try{
   const data=await api('POST',{operation:'discover-models',provider:p.id},ctl.signal);
   if(ctl.signal.aborted)return;
   if(!Array.isArray(data.models)||data.models.some(id=>typeof id!=='string'||!p.models?.includes(id)))throw Error();
   const ids=data.models as string[];
   setCatalog(s=>({...s,[p.id]:{models:ids,note:ids.length?
     'Listed by provider: '+ids.join(', ')+(data.partial?' (partial list).':'.'):
     'No approved models appeared in the returned list. Your selection is unchanged.'}}));
  }catch(err){if(!ctl.signal.aborted)setCatalog(s=>({...s,[p.id]:{note:err instanceof Error&&err.message.endsWith('Your selection has not changed.')?err.message:'Model list unavailable. Your selection is unchanged.'}}));}
  finally{if(catalogWork.current.get(p.id)===ctl)catalogWork.current.delete(p.id);}
 }
 function chooseModel(p:Provider,id:string){
  if(busy||!p.models?.includes(id))return;
  setModels(s=>({...s,[p.id]:id}));
 }
 const providerLookup=useRef<AbortController|null>(null);
 const refreshProviders=useCallback(async()=>{
  for(const ctl of catalogWork.current.values())ctl.abort();
  catalogWork.current.clear();setCatalog({});setRuntimePreferences({});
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
   setProviderId(current=>current.startsWith('personal:')||list.some(p=>p.id===current&&p.available)?current:'');
   setNotice(personalApi?'Select a personal or runtime-managed provider in Settings.':first?'Providers ready. Select the model you want to use.':'Set OMH_OLLAMA_MODEL for local chat, or configure a provider API key.');
   if(first)setShowConnect(false);
  }catch(error){
   if(lookup.signal.aborted)return;
   // Suspend sending until discovery succeeds. Keep the selection for a retry.
   setProviders([]);
   const message=error instanceof Error?error.message:'Connection failed';
   setNotice(message);
   if(!local)setShowConnect(true);
  }
 },[api,local,personalApi]);
 useEffect(()=>{
  void refreshProviders();
  return ()=>{providerLookup.current?.abort();for(const ctl of catalogWork.current.values())ctl.abort();};
 },[refreshProviders]);
 useLayoutEffect(()=>{
  const log=thread.current;
  if(log && followReply.current)log.scrollTop=log.scrollHeight;
 },[history,busy,view,waitingForReply,showSettings]);
 useEffect(()=>()=>abort.current?.abort(),[]);

 async function submit(event:FormEvent){
  event.preventDefault();
  const content=codingDraftRecipient!==null?draft:draft.trim();
  if(codingDraftRecipient!==null&&codingDraftRecipient!==codingRecipientIdentity){setNotice('The approved source draft belongs to a different model or account. Return to it, or start a new chat and review the excerpt again.');return;}
  if((!content.trim()&&!files.length)||!selected||!modelReady||busy||readingFiles||personalPending.current)return;
  followReply.current=true;
  const requestedProvider=selected.id;
  // Retain file contents in bounded conversation memory. Disk checkpoints keep names only.
  let held=files.reduce((n,f)=>n+Math.max(f.original.size,f.size),0),heldCount=files.length;
  const prior=history.slice();
  for(let i=prior.length-1;i>=0;i--){
   const m=prior[i];if(!m.attachments)continue;
   held+=m.attachments.reduce((n,f)=>n+Math.max(f.original.size,f.size),0);heldCount+=m.attachments.length;
   if(i<prior.length-15||held>limits.bytes||heldCount>limits.files){
    const {attachments,...rest}=m;
    prior[i]={...rest,content:m.content+'\n[Reattach to access: '+attachments.map(f=>f.name).join(', ')+']'};
   }
  }
  const user:TranscriptMessage={role:'user',content,...(files.length?{attachments:files}:{})};
  const input=[...prior,user];
  setFileError('');setFiles([]);
  setBusy(true);
  if(nativeDesign)setWaitingForReply(true);
  setDraft('');
  setHistory(input);
  setNotice(nativeDesign?'':'Contacting '+selected.label+'…');
  const controller=new AbortController();abort.current=controller;
  let partialText='';
  try{
   const update=(text:string)=>{
    if(controller.signal.aborted)return;
    partialText=text;
    if(nativeDesign&&text.trim())setWaitingForReply(false);
    setHistory([...input,{role:'assistant' as const,content:text}]);
   };
   let result:Record<string,unknown>;
   if(personalSelected){
    if(!personalApi||!personalSession)throw Error('Personal connection expired. Reconnect in Settings.');
    const request=chatRequest(personalSelected.id,input.filter(message=>!message.incomplete),selectedModel);
    const connection={provider:personalSelected.id,handle:personalSession.handle};
    const off=personalApi.onDelta(event=>{if(event.handle===connection.handle)update(event.text);});
    const stop=()=>{void personalApi.stop(connection).catch(()=>{});};
    controller.signal.addEventListener('abort',stop,{once:true});
    try{
     controller.signal.throwIfAborted();
     result=await personalApi.send({...connection,model:selectedModel,messages:request.messages});
     controller.signal.throwIfAborted();
    }finally{controller.signal.removeEventListener('abort',stop);off();}
    if(result.model!==selectedModel)throw Error('Personal reply model could not be verified.');
   }else{
    result=await api('POST',chatRequest(requestedProvider,input.filter(message=>!message.incomplete),local&&managedSelected?.models?selectedModel:undefined),controller.signal,update);
   }
   if(typeof result.text!=='string'||!result.text.trim())throw new Error('Model returned an empty answer.');
   setHistory([...input,{role:'assistant' as const,content:result.text}]);
   // Keep the binding for all subsequent turns in this source-bearing chat.
   setNotice('Response from '+selected.label+' · '+(personalSelected?'Requested model: ':'')+(typeof result.model==='string'?result.model:selectedModel));
  }catch(error){
   if(partialText && !controller.signal.aborted){
    setHistory([...prior,{...user,incomplete:true},
     {role:'assistant' as const,content:partialText,incomplete:true}]);
   }else{
    setHistory(history);
   }
   setDraft(current=>current || content);setFiles(files);
   setNotice(controller.signal.aborted?'Reply stopped.':personalSelected?personalFailure(error):error instanceof Error?error.message:'Request failed.');
  }finally{setBusy(false);if(nativeDesign)setWaitingForReply(false);abort.current=null;}
 }

 function keyDown(event:KeyboardEvent<HTMLTextAreaElement>){
  if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();event.currentTarget.form?.requestSubmit();}
 }

 function connectWorkspace(){
  const nextToken=tokenDraft.trim();
  if(!local && nextToken!==token){
   resetFiles();setHistory([]);setDraft('');setProviders([]);
   setProviderId('');
   setToken(nextToken);
  }else{
   void refreshProviders();
  }
  setShowConnect(false);
 }

 function applyPrivacy(action:PrivacyAction,id:string|null=null){
  const api=desktopCheckpoint();
  if(!api||!privacy||busy)return false;
  try{
   const result=api.changePrivacy(action,id,privacy.revision);
   if(!result){setPrivacyError(true);setNotice('Chat storage could not be changed. Nothing was confirmed.');return false;}
   resetFiles();setPrivacy(result.privacy);
   setPins(previous=>previous.filter(id=>result.privacy.conversations.some(chat=>chat.id===id)));
   setChatQuery('');
   setReviewRecipient(result.snapshot.providerId.startsWith('personal:')&&Boolean(result.snapshot.history.length||result.snapshot.draft));
   setProviderId(result.snapshot.providerId);setHistory(result.snapshot.history);setDraft(result.snapshot.draft);setCodingDraftRecipient(null);setCodingChatGeneration(n=>n+1);
   setPrivacyRequest(null);setPrivacyError(false);
   if(action==='retry-restore')setNotice('Saved chats and draft loaded.');
   return true;
  }catch{setPrivacyError(true);return false;}
 }
 function changeProvider(id:string){
  if(personalPending.current)return false;
  if(id===providerId)return true;
  if(privacy?.enabled&&!applyPrivacy('new'))return false;
  const managed=providers.find(p=>p.id===id);
  if(managed?.available&&managed.discovery)void discoverModels(managed);
  setReviewRecipient(false);resetFiles();setProviderId(id);setHistory([]);setDraft('');setCodingDraftRecipient(null);setCodingChatGeneration(n=>n+1);setNotice('New conversation.');return true;
 }
 function newChat(){
  if(privacy?.enabled&&!applyPrivacy('new'))return;
  setReviewRecipient(false);resetFiles();setHistory([]);setDraft('');setCodingDraftRecipient(null);setCodingChatGeneration(n=>n+1);setNotice('New conversation.');
 }
 function askPrivacy(action:PrivacyAction,text:string,id:string|null=null){
  setPrivacyError(false);setPrivacyRequest({action,id,text:codingDraftRecipient!==null?text+' The current session-only coding chat may be discarded; it is not saved.':text});
 }
 function closeNativeSettings(){if(personalPending.current)return;setAnalysisInput(undefined);setShowSettings(false);}
 function openSettings(){
  setAnalysisInput(undefined);
  setChatQuery('');setPrivacy(desktopCheckpoint()?.privacy()??null);
  setPrivacyRequest(null);setPrivacyError(false);setShowSettings(true);
 }
 function analyzeAttachment(file:LocalFile){
  if(!nativeDesign||!pythonAnalysis||busy||readingFiles||!canAnalyzeAttachment(file))return;
  openSettings();setAnalysisInput(file);
 }
 const offerAnalysis=nativeDesign&&pythonAnalysis?analyzeAttachment:undefined;
 function selectView(next:(typeof MENU)[number]){if(personalPending.current||next==='Coding'&&(!nativeDesign||!local))return;closeNativeSettings();setView(next);setMenu(false);if(menu)menuToggle.current?.focus();}
 // Stage explicit source selections only as drafts. Never replace a draft,
 // launch a provider request, or bypass normal recipient consent.
 const codingRecipient=selected?.label&&selectedModel?selected.label+' · '+selectedModel+(personalSession?' · '+personalSession.endpoint:''):'No active model';
 const codingRecipientIdentity=personalSession?JSON.stringify([providerId,selectedModel,personalSession.endpoint,personalSession.handle,codingChatGeneration]):'';
 // Runtime-managed slots do not expose a verified account identity; limit
 // source handoff to a selected personal provider session in this window.
 const canStageCode=nativeDesign&&local&&Boolean(personalSession&&codingRecipientIdentity)&&modelReady&&!busy&&!readingFiles&&!personalPending.current&&!draft&&!files.length&&(!history.length&&codingDraftRecipient===null||codingDraftRecipient===codingRecipientIdentity);
 const codingRecipientChanged=codingDraftRecipient!==null&&codingDraftRecipient!==codingRecipientIdentity;
 // Suggestions and rendered model actions cannot silently replace a source
 // review/draft or re-purpose a bound coding conversation. Manual typing,
 // Copy reply and a deliberate New chat remain available.
 function composeOrdinaryDraft(text:string){
  if(codingDraftRecipient!==null){setNotice('Coding chat is bound to the reviewed source recipient. Edit the draft manually or start a new chat.');return;}
  setDraft(text);
 }
 function stageCodeSnippet(text:string){
  if(!canStageCode||!text||text.length>8000)return false;
  setCodingDraftRecipient(codingRecipientIdentity);setDraft(text);selectView('Chat');setNotice('Selected source excerpt added to draft. Review it and press Send when ready.');return true;
 }

 const mcpSettings=<section aria-labelledby="native-mcp-title">
      <h3 id="native-mcp-title">MCP</h3>
      <p>{local?'Manage the local read-only evidence bridge in Plugins. Existing approvals still apply.':'View the read-only evidence bridge status in Plugins. Controls require a local runtime.'}</p>
      <button type="button" onClick={()=>selectView('Plugins')}>Open MCP in Plugins</button>
     </section>;
 const settingsControls=<>
      <p>{personalApi?'Choose your own session API key, or use a runtime-managed connection. Runtime keys remain private and unchanged.':'Providers are configured on your OMH runtime, never in this browser. Keys stay on your server.'}</p>
      {privacy&&<section aria-label="Chat privacy">
       <h3>Chat privacy</h3>
       <p>{codingDraftRecipient!==null?'This coding chat is session-only and cannot be saved. Changing saved-chat settings can leave it.':privacy.restoreBlocked?'Saved chats could not be loaded. Changes in this window are kept in memory.':privacy.enabled?'Encrypted saving is on. Chats and drafts are stored locally on this desktop.':'Saving is off. Chats and drafts are only kept while this app is running.'}</p>
       {privacy.restoreBlocked?<button data-chat-privacy="retry-restore" disabled={busy} onClick={()=>askPrivacy('retry-restore',history.length||draft?'Load the saved chats and replace the conversation and draft in this window?':'Retry loading the encrypted chats and draft from this desktop?')}>Retry loading saved chats</button>
        :!privacy.enabled?<button data-chat-privacy="enable" disabled={busy} onClick={()=>askPrivacy('enable','Save the current and future chats and drafts encrypted on this desktop? Enabling replaces any old checkpoint that had no consent record.')}>Enable encrypted saving</button>
        :<button data-chat-privacy="disable" disabled={busy} onClick={()=>askPrivacy('disable','Turn off saving and delete saved chats and drafts from this desktop?')}>Turn off saving</button>}
       <button data-chat-privacy="delete-all" disabled={busy} onClick={()=>askPrivacy('delete-all','Delete all chats and drafts from this desktop? Provider credentials are kept.')}>Delete all chats and drafts</button>
       {privacy.conversations.length>0&&<label>Search saved chats
        <input type="search" placeholder="Search chat titles" autoComplete="off" value={chatQuery} onChange={e=>setChatQuery(e.target.value)}/>
       </label>}
       {privacy.conversations.length>0&&<ul aria-label="Saved conversations">
        {privacy.conversations.filter(chat=>chat.title.toLowerCase().includes(chatQuery.trim().toLowerCase()))
         .sort((a,b)=>Number(pins.includes(b.id))-Number(pins.includes(a.id))).map(chat=><li key={chat.id}><span>{chat.title}</span>{' '}
         <button type="button" aria-pressed={pins.includes(chat.id)} title="Pin for this session"
           onClick={()=>setPins(ids=>ids.includes(chat.id)?ids.filter(id=>id!==chat.id):[chat.id,...ids])}>
           {pins.includes(chat.id)?'Unpin':'Pin'}
         </button>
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
      {personalApi&&<PersonalProviderSettings profiles={profiles} onProfiles={setProfiles} onPreferences={rememberPreferences} providers={personalProviders} sessions={personalSessions} busy={busy||personalWork} selected={providerId}
       onConfigure={configurePersonal} onDiscover={discoverPersonal} onForget={forgetPersonal} onModel={choosePersonalModel} onChoose={id=>{if(changeProvider(personalId(id))){setView('Chat');closeNativeSettings();}}}/>}
      {personalApi&&<><h4>Runtime-managed providers</h4><p>These keys are configured outside the app. Personal keys cannot replace them.</p><button type="button" disabled={busy||personalWork} onClick={()=>void refreshProviders()}>Refresh runtime providers</button></>}
      {providers.length===0?<p>No runtime providers loaded yet.</p>:<ul className="provider-model-settings">
        {providers.map(p=><li key={p.id}><strong>{p.label}</strong>{local&&p.models?.length?
          <label>Model for {p.label}<select value={models[p.id]??p.model} disabled={busy||!p.available} onChange={e=>chooseModel(p,e.target.value)}>
           {models[p.id]&&!p.models.includes(models[p.id])&&<option value={models[p.id]} disabled>Selection no longer approved</option>}
           {p.models.map(id=><option key={id} value={id}>{id}{id===p.model?' (configured)':''}</option>)}</select></label>:
          <small>Model: {p.model||'Not configured'}</small>}
         <small>{p.available?'Configured':p.id==='ollama'?'Set OMH_OLLAMA_MODEL':'Check runtime key and model configuration'}</small>
         {local&&p.discovery&&p.available?<button type="button" disabled={busy||catalog[p.id]?.loading} onClick={()=>void discoverModels(p)}>Discover models for {p.label}</button>:null}
         <small role="status">{catalog[p.id]?.note??(local&&p.discovery&&p.available?'Checks approved models with this provider. No chat is sent.':'Using runtime configuration.')}</small></li>)}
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
    {MENU.map((item,index)=>item==='Coding'&&(!nativeDesign||!local)?null:<button key={item} className={!nativeSettings&&view===item?'selected':''} aria-current={!nativeSettings&&view===item?'page':undefined} onClick={()=>selectView(item)}>
      <span className="nav-symbol" aria-hidden>{['◇','▣','♙','☷','▤','⎇','⬡','⛨','≋','◷','✦','⌘'][index]}</span>{item}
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
   </div><div className="header-right"><span className="status"><span className={'small-dot'+(modelReady?' connected':'')}/>{modelReady?'Model ready':'No model selected'}</span>
   <button onClick={openSettings} className="settings-button settings-gear" aria-label="Settings" title="Settings" aria-current={nativeSettings?'page':undefined}>{nativeDesign?<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round"><path d="M5 6h14M5 12h14M5 18h14"/><circle cx="9" cy="6" r="2" fill="var(--preview-base)"/><circle cx="15" cy="12" r="2" fill="var(--preview-base)"/><circle cx="10" cy="18" r="2" fill="var(--preview-base)"/></svg>:'⚙'}</button>
   <button onClick={()=>{if(personalApi)openSettings();else{setShowConnect(true);setTokenDraft('');}}} className="settings-button">{personalApi||(local&&view==='Plugins')?'Providers':'Connect'}</button></div></header>
   {nativeSettings?<main className="web-settings native-settings" aria-labelledby="native-settings-title">
    <div className="web-settings-inner">
     <div className="web-settings-heading">
      <div><span className="eyebrow">WORKSPACE</span><h1 id="native-settings-title" ref={nativeSettingsHeading} tabIndex={-1}>Settings</h1></div>
      <button type="button" aria-label="Close" disabled={personalWork} onClick={closeNativeSettings}>Back to {view.toLowerCase()}</button>
     </div>
     {settingsControls}
     {pythonAnalysis&&<PythonAnalysis api={pythonAnalysis} attachment={analysisInput} clearAttachment={()=>setAnalysisInput(undefined)}/>}
     <section aria-labelledby="native-workspace-title">
      <h3 id="native-workspace-title">Workspace</h3>
      <p>View local workspace information and runtime controls.</p>
      <button type="button" onClick={()=>selectView('Workspace')}>Open Workspace</button>
     </section>
     {mcpSettings}
     <button type="button" className="primary" disabled={personalWork} onClick={closeNativeSettings}>Done</button>
    </div>
   </main>:view==='Chat'?<main className="chat-layout">
    <div className="chat-top">
     <div>{!nativeDesign&&<span className="eyebrow">UNIVERSAL AI WORKSPACE</span>}<h1>Chat</h1></div>
     <div className="model-controls"><label className={nativeDesign?'sr-only':undefined} htmlFor="chat-provider">Provider</label>
       <select id="chat-provider" value={providerId} onChange={e=>changeProvider(e.target.value)} disabled={busy||personalWork}>
        <option value="">Choose a provider</option>
        {providers.map(p=><option key={p.id} value={p.id} disabled={!p.available}>{p.label}{personalApi?' · Runtime':''}{!p.available?(p.id==='ollama'?' · configure local model':' · configure key'):''}</option>)}
        {personalProviders.map(p=><option key={personalId(p.id)} value={personalId(p.id)} disabled={!personalSessions[p.id]}>{p.label} · Personal{!personalSessions[p.id]?' · Settings':''}</option>)}
        {providerId.startsWith('personal:')&&!personalSelected&&<option value={providerId} disabled>Personal connection unavailable · Settings</option>}
       </select>
       <button onClick={newChat} disabled={busy||personalWork} title="New chat">+ New</button>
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
       <div className="suggestions">{['Plan a project','Review some code','Explain a concept'].map(x=><button key={x} disabled={codingDraftRecipient!==null} onClick={()=>composeOrdinaryDraft(x)}>{x}{nativeDesign&&<svg className="suggestion-arrow" aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15"><path d="M3 9 9 3M4 3h5v5"/></svg>}</button>)}</div>
     </div>:<div className="messages">{history.map((m,i)=><article className={'message '+m.role} key={i}>
       <span className={nativeDesign&&m.role==='assistant'?'message-role assistant-byline':'message-role'}>
        {nativeDesign&&m.role==='assistant'&&<ChatOrb variant="purple" drifting={i===latestAssistant}/>}{m.role==='user'?'YOU':(selected?.label??'ASSISTANT').toUpperCase()}
       </span>
       {m.incomplete&&m.role==='assistant'&&<span className="message-role">Incomplete reply</span>}
       <div className="message-body">{m.role==='assistant'?<AssistantReply text={m.content} streaming={Boolean(m.incomplete)||(busy&&i===history.length-1)} onCompose={composeOrdinaryDraft}/>:<p>{m.content}</p>}</div>
       {nativeDesign&&m.role==='user'&&m.content&&<button type="button" className="edit-draft"
        disabled={codingDraftRecipient!==null||busy||readingFiles||!!draft||files.length>0} title="Copy text into an empty ordinary chat draft without sending files"
        onClick={()=>{if(codingDraftRecipient!==null)return;composeOrdinaryDraft(m.content);document.getElementById('message')?.focus();}}>Edit as draft</button>}
       {Boolean(m.attachments?.length)&&m.attachments&&<FileChips files={m.attachments} analyze={offerAnalysis} canAnalyze={canAnalyzeAttachment} locked={readingFiles||busy}/>}
       {m.role==='assistant'&&!m.incomplete&&(!busy||i<history.length-1)&&<ReplyDownloads text={m.content}/>}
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
     {codingDraftRecipient!==null&&<div role="group" aria-label="Session-only coding chat" className="session-recipient"><span>This source-bearing coding chat stays in memory and will not be saved. All turns are bound to your reviewed model and personal account. New chat or restoring another chat leaves this session.</span></div>}
     {codingRecipientChanged&&<div role="group" aria-label="Source draft recipient changed" className="session-recipient"><span>Source chat was reviewed for another model or account. Return to it or start a new chat and review the excerpt again.</span><button type="button" disabled={busy} onClick={newChat}>Start new chat</button></div>}
     {needsReview&&personalSession&&<div role="group" aria-label="Review chat recipient" className="session-recipient">
      <span>Allow this chat, draft and any files to be used with the current key at {personalSession.endpoint}?</span>
      <button type="button" onClick={()=>setReviewRecipient(false)}>Allow for this chat</button>
      <button type="button" onClick={newChat}>Start new chat</button>
     </div>}
     <form className="composer" data-native-design={nativeDesign?'true':undefined} aria-busy={nativeDesign?busy:undefined} onSubmit={submit}>
       {files.length>0&&<FileChips files={files} analyze={offerAnalysis} canAnalyze={canAnalyzeAttachment} locked={readingFiles||busy} remove={i=>setFiles(files.filter((_,j)=>j!==i))}/>}
       {fileError&&<p role="alert" className="attachment-error">{fileError}</p>}
       <div className={nativeDesign?'liquid-compose-input':undefined}>
        {nativeDesign&&<ChatOrb variant="black"/>}
        <label htmlFor="message" className="sr-only">Send a message</label>
        <textarea id="message" value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={keyDown} rows={2} maxLength={8000} placeholder="Message OpenMind Harness…" />
       </div>
       <div className="compose-row"><div className="file-actions"><FileTools key={fileSession} files={files} onFiles={setFiles} onLoading={setReadingFiles} onError={setFileError} disabled={busy}/>
         {personalSelected&&personalSession?
          <ModelPicker compact preferences={personalSession.preferences}
            onPreferences={next=>rememberPreferences(personalSelected.id,personalSession.handle,next)} key={personalSelected.id} label={personalSelected.id==='custom'?new URL(personalSession.endpoint).host:personalSelected.label}
            models={personalSession.models} value={selectedModel} disabled={busy||personalWork} status={personalSession.note}
            onChange={id=>{if(personalSession.models.includes(id))choosePersonalModel(personalSelected.id,id);}}/>:
          local&&managedSelected&&managedSelected.models?.length?
          <ModelPicker compact preferences={runtimePreferences[managedSelected.id]}
            onPreferences={nativeDesign?next=>setRuntimePreferences(old=>({...old,[managedSelected.id]:next})):undefined} key={managedSelected.id} label={managedSelected.label}
            models={catalog[managedSelected.id]?.models??managedSelected.models} value={selectedModel} disabled={busy||personalWork}
            onChange={id=>chooseModel(managedSelected,id)}/>:
          <button type="button" className="composer-model" onClick={openSettings} disabled={busy||personalWork}><span>{selectedModel||'Models'}</span>⌄</button>}
         </div>
        {busy?<button type="button" className={nativeDesign?"composer-send composer-stop":undefined} aria-label="Stop" title="Stop response" onClick={event=>{event.preventDefault();abort.current?.abort();}}>{nativeDesign?<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>:"Stop"}</button>:
       <button type="submit" className={nativeDesign?"composer-send":undefined} aria-label="Send ↑" title="Send message" disabled={!modelReady||readingFiles||codingRecipientChanged||(!draft.trim()&&!files.length)}>{nativeDesign?<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>:"Send ↑"}</button>}</div>
     </form>
     <div className="privacy-note">{personalApi?'Personal keys are session-only. Runtime keys remain private. Messages are sent only to your selected provider.':'Keys stay on your server. Messages are sent only to the provider you select.'}</div>
     {privacy?.restoreBlocked&&<p role="alert">Saved chats could not be loaded. Open Settings to retry.</p>}
     {checkpointError&&<p role="alert">Chat recovery checkpoint unavailable. Recent text may not survive a renderer restart.</p>}
    </div>
   </main>:view==='Coding'?null:<RuntimeView key={view==='Lab'?'Lab':'Runtime'} activity={nativeDesign&&local?activity:undefined} view={view} token={token} local={local} onConnect={()=>setShowConnect(true)}/>}
   {nativeDesign&&local&&<CodingWorkspace hidden={view!=='Coding'||nativeSettings} recipient={codingRecipient} recipientIdentity={codingRecipientIdentity} canStage={canStageCode} onStage={stageCodeSnippet}/>}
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
      {mcpSettings}
      <div className="dialog-actions"><button className="primary" onClick={closeNativeSettings}>Done</button></div>
    </section>
   </Modal>}
 </div>;
}
