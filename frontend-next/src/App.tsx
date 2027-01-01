import {useCallback,useLayoutEffect,useEffect,useRef,useState,type ReactNode,type FormEvent,type KeyboardEvent} from 'react';
import {MarkDownRenderer} from '@openuidev/react-ui';
import {Renderer} from '@openuidev/react-lang';
import {openuiLibrary} from '@openuidev/react-ui/genui-lib';
import {chatRequest,type ChatMessage} from './chatContext';
import {readReply} from './readReply';
import {modelReceipt} from '../../lib/render-models.mjs';
import {ChatModels,type Preferences} from './ChatModels';
import {ProviderModels} from './ProviderModels';
import {RuntimeView} from './RuntimeView';
import {ChatOrb} from './ComposerOrb';
import {FileTools,FileChips} from './FileTools';
import {ReplyDownloads} from './ReplyDownloads';
import {limits,type LocalFile} from './chatFiles';
import {customEndpoint,validCustomModel,validBearer,sendCustomChat,anthropicEndpoint,ANTHROPIC_ENDPOINT,ANTHROPIC_PROVIDER,validAnthropicModel,type CustomProviderConfig} from '../../lib/custom-provider.mjs';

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

type Provider={id:string;label:string;model:string;available:boolean};
const publicByok = import.meta.env.MODE === 'render-byok';
const sharedGemini = 'hosted-gemini';
const customId='custom-compatible';
type CustomProtocol='openai'|'anthropic';
const renderDemo = import.meta.env.MODE === 'render-demo' || publicByok;
const MENU=['Chat','Workspace','Agents','Tasks','Memory','Workflows','Plugins','Logs','Schedules','Skills'] as const;

function sameOriginChat(){
 const host=window.location.hostname;
 return !renderDemo && (host==='127.0.0.1'||host==='localhost');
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
 const [restored]=useState(restoreDesktopChat);
 const [checkpointError,setCheckpointError]=useState(false);
 const [privacy,setPrivacy]=useState(()=>desktopCheckpoint()?.privacy()??null);
 const [privacyRequest,setPrivacyRequest]=useState<{action:PrivacyAction;id:string|null;text:string}|null>(null);
 const [token,setToken]=useState('');
 const [tokenDraft,setTokenDraft]=useState('');
 const [keyProvider,setKeyProvider]=useState('');
 const [modelOptions,setModelOptions]=useState<Record<string,{ids:string[];discover:boolean}>>({});
 const [namedDraft,setNamedDraft]=useState('');
 const [preferences,remember]=useState<Preferences>({favorites:[],recent:[]});
 const [activeModel,setActiveModel]=useState('');
 const sharedAutoSelected=useRef(false);
 const [byokProvider,setByokProvider]=useState('');
 const [approvedOrigins,setApprovedOrigins]=useState<string[]>([]);
 const [customConfig,setCustomConfig]=useState<(CustomProviderConfig&{protocol:CustomProtocol})|null>(null);
 const [protocolDraft,setProtocolDraft]=useState<CustomProtocol>('openai');
 const [anthropicModels,setAnthropicModels]=useState<string[]>([]);
 const [endpointDraft,setEndpointDraft]=useState('');
 const discoveredCustom=useRef(false);
 const [modelDraft,setModelDraft]=useState('');
 const [customConsent,setCustomConsent]=useState(false);
 const [customKeyDraft,setCustomKeyDraft]=useState('');
 const [showCustomEditor,setShowCustomEditor]=useState(false);
 let configuredEndpoint='';
 try{configuredEndpoint=protocolDraft==='anthropic'?(anthropicModels.length?anthropicEndpoint(endpointDraft):''):customEndpoint(endpointDraft,approvedOrigins);}catch{/* UI shows validation state. */}
 const validDraftModel=protocolDraft==='anthropic'?anthropicModels.includes(modelDraft):validCustomModel(modelDraft.trim());
 const [providers,setProviders]=useState<Provider[]>([]);
 const [providerId,setProviderId]=useState(restored?.providerId??'');
 const [draft,setDraft]=useState(restored?.draft??'');
 const [history,setHistory]=useState<TranscriptMessage[]>(restored?.history??[]);
 const [files,setFiles]=useState<LocalFile[]>([]);
 const [fileError,setFileError]=useState('');
 const [readingFiles,setReadingFiles]=useState(false);
 const [fileSession,setFileSession]=useState(0);
 function resetFiles(){setFiles([]);setFileError('');setFileSession(value=>value+1);}

 const [busy,setBusy]=useState(false);
 const [waitingForReply,setWaitingForReply]=useState(false);
 const latestAssistant=publicByok&&!waitingForReply?history.reduce((latest,message,index)=>message.role==='assistant'?index:latest,-1):-1;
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
 const [confirmClearChat,setConfirmClearChat]=useState(false);
 const [settingsNotice,setSettingsNotice]=useState('');
 const publicSettings=publicByok&&showSettings;
 const webSettingsHeading=useRef<HTMLHeadingElement>(null);
 const settingsTrigger=useRef<HTMLButtonElement>(null);
 const previousChatScroll=useRef<number|null>(null);
 useEffect(()=>{if(publicSettings)webSettingsHeading.current?.focus();},[publicSettings]);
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
 const customReady=publicByok&&customConfig!==null&&(customConfig.protocol==='anthropic'?customConfig.endpoint===ANTHROPIC_ENDPOINT&&anthropicModels.includes(customConfig.model):approvedOrigins.includes(new URL(customConfig.endpoint).origin));
 const draftProvider=providers.find(p=>p.id===keyProvider);
 const allowedDraft=modelOptions[keyProvider]?.ids??(draftProvider?[draftProvider.model]:[]);
 const draftChoice=namedDraft||draftProvider?.model||'';
 const editingKey=tokenDraft.trim()||(keyProvider===byokProvider?token:'');
 const isCustom=publicByok&&providerId===customId;
 const selected=isCustom?(customReady?{id:customId,label:customConfig!.protocol==='anthropic'?'Anthropic · via Render':'Custom (OpenAI-compatible)',model:customConfig!.model,available:true}:undefined):providers.find(p=>p.id===providerId&&(publicByok?(p.id===sharedGemini?p.available:p.id===byokProvider&&Boolean(token)):p.available));

 const connections=providers.flatMap(p=>{
  if(p.id===sharedGemini&&p.available)return [{...p,provider:p.id,keyValue:'',discover:false}];
  if(p.id!==byokProvider||!token||!modelOptions[p.id]?.ids.includes(activeModel))return [];
  return [{...p,model:activeModel,provider:p.id,keyValue:token,allowed:modelOptions[p.id].ids,discover:modelOptions[p.id].discover}];
 });
 const customConnection=customConfig&&customReady?[{
  id:customId,model:customConfig.model,keyValue:customConfig.key,discover:true,
  ...(customConfig.protocol==='anthropic'?
   {label:'Anthropic · via Render',provider:ANTHROPIC_PROVIDER,allowed:anthropicModels}:
   {label:'Custom · '+new URL(customConfig.endpoint).host,provider:'custom',custom:true,endpoint:customConfig.endpoint,origins:approvedOrigins})
 }]:[];
 function chooseChatModel(id:string,model:string){
  if(id===customId&&customConfig)setCustomConfig({...customConfig,model});
  else if(id===byokProvider)setActiveModel(model);
  changeProvider(id);
 }

 const api=useCallback(async (method:'GET'|'POST',body?:unknown,signal?:AbortSignal,update?:(text:string)=>void,anthropicKey?:string)=>{
  const headers:Record<string,string>={};
  if(update)headers.Accept='application/x-ndjson';
  if(!local&&(!publicByok||(method==='POST'&&(body as {provider?:string})?.provider!==sharedGemini))){
   const key=publicByok&&method==='POST'&&(body as {provider?:string})?.provider===ANTHROPIC_PROVIDER?anthropicKey:token;
   if(!key)throw new Error(publicByok?'Enter your provider API key.':'Dashboard access token required.');
   headers.Authorization='Bearer '+key;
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
   if(publicByok){
    setApprovedOrigins(Array.isArray(data.customOrigins)?data.customOrigins.filter((v):v is string=>typeof v==='string'):[]);
    setAnthropicModels(Array.isArray(data.customAnthropicModels)?data.customAnthropicModels.filter((v):v is string=>typeof v==='string'&&validAnthropicModel(v)):[]);
    const options:Record<string,{ids:string[];discover:boolean}>={};
    for(const p of list.filter(p=>p.id!==sharedGemini)){
     const entry=(data.modelOptions as Record<string,{ids?:unknown;discover?:unknown}>|undefined)?.[p.id];
     options[p.id]={ids:Array.isArray(entry?.ids)?entry.ids.filter((m):m is string=>typeof m==='string'&&validCustomModel(m)):[p.model],discover:entry?.discover===true};
    }
    setModelOptions(options);
    const keyOptions=list.filter(p=>p.id!==sharedGemini);
    const hosted=list.find(p=>p.id===sharedGemini&&p.available);
    setKeyProvider(current=>keyOptions.some(p=>p.id===current)?current:keyOptions[0]?.id??'');
    if(hosted&&!sharedAutoSelected.current){sharedAutoSelected.current=true;setProviderId(current=>current||hosted.id);}
    setNotice(token?'Provider key set for this tab.':hosted?'':'Connect with your own provider key to start chatting.');
    return;
   }
   const first=list.find(p=>p.available);
   setProviderId(current=>list.some(p=>p.id===current&&p.available)?current:'');
   setNotice(first?'Providers ready. Select the model you want to use.':renderDemo?'No demo model is configured.':'Set OMH_OLLAMA_MODEL for local chat, or configure a provider API key.');
   if(first)setShowConnect(false);
  }catch(error){
   if(lookup.signal.aborted)return;
   // Suspend sending until discovery succeeds. Keep the selection for a retry.
   setProviders([]);setModelOptions({});setApprovedOrigins([]);setAnthropicModels([]);
   const message=error instanceof Error?error.message:'Connection failed';
   setNotice(message);
   if(!local)setShowConnect(true);
  }
 },[api,local,token]);
 useEffect(()=>{
  void refreshProviders();
  return ()=>providerLookup.current?.abort();
 },[refreshProviders]);
 useLayoutEffect(()=>{
  const log=thread.current;
  if(!log)return;
  if(followReply.current)log.scrollTop=log.scrollHeight;
  else if(previousChatScroll.current!==null)log.scrollTop=previousChatScroll.current;
  previousChatScroll.current=null;
 },[history,busy,view,waitingForReply,publicSettings]);
 useEffect(()=>()=>abort.current?.abort(),[]);

 async function submit(event:FormEvent){
  event.preventDefault();
  const content=draft.trim();
  if((!content&&!files.length)||!selected||busy||readingFiles)return;
  if(isCustom&&files.length){setFileError('Remove attachments before sending text to a custom endpoint.');return;}
  followReply.current=true;
  const requestedProvider=selected.id;
  const requestedModel=publicByok&&requestedProvider===byokProvider&&activeModel?activeModel:selected.model;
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
  setFiles([]);setFileError('');
  setBusy(true);
  if(publicByok)setWaitingForReply(true);
  setDraft('');
  setHistory(input);
  setNotice(publicByok?'':'Contacting '+selected.label+'…');
  const controller=new AbortController();abort.current=controller;
  let partialText='';
  try{
   const request=chatRequest(requestedProvider,input.filter(message=>!message.incomplete));
   const update=(text:string)=>{
    partialText=text;
    if(publicByok&&text.trim())setWaitingForReply(false);
    setHistory([...input,{role:'assistant' as const,content:text}]);
   };
   const result=isCustom&&customConfig
    ?customConfig.protocol==='anthropic'
     ?await api('POST',{provider:ANTHROPIC_PROVIDER,model:customConfig.model,messages:request.messages},controller.signal,update,customConfig.key)
     :await sendCustomChat(customConfig,request.messages,approvedOrigins,controller.signal)
    :await api('POST',publicByok&&requestedProvider===byokProvider&&activeModel?{...request,model:requestedModel}:request,controller.signal,update);
   if(typeof result.text!=='string'||!result.text.trim())throw new Error('Model returned an empty answer.');
   setHistory([...input,{role:'assistant' as const,content:result.text}]);
   setNotice('Response from '+selected.label+' · '+modelReceipt(result.model,requestedModel));
  }catch(error){
   if(partialText && !controller.signal.aborted){
    setHistory([...prior,{role:'user' as const,content:content||'[Attachment send incomplete]',incomplete:true},
     {role:'assistant' as const,content:partialText,incomplete:true}]);
   }else{
    setHistory(history);
   }
   setDraft(current=>current || content);setFiles(files);
   setNotice(controller.signal.aborted?'Reply stopped.':error instanceof Error?error.message:'Request failed.');
  }finally{setBusy(false);if(publicByok)setWaitingForReply(false);abort.current=null;}
 }

 function keyDown(event:KeyboardEvent<HTMLTextAreaElement>){
  if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();event.currentTarget.form?.requestSubmit();}
 }

 function connectWorkspace(){
  const nextToken=publicByok?editingKey:tokenDraft.trim();
  if(publicByok){
   if(!keyProvider||!validBearer(nextToken)||!allowedDraft.includes(draftChoice))return;
   setCustomConfig(null);
   if(byokProvider!==keyProvider||token!==nextToken)remember({favorites:[],recent:[]});
   if(providerId!==keyProvider||byokProvider!==keyProvider||token!==nextToken||activeModel!==draftChoice){setHistory([]);setDraft('');resetFiles();}
   setActiveModel(draftChoice);setByokProvider(keyProvider);
   setProviderId(keyProvider);
   setToken(nextToken);
   setTokenDraft('');
   setNotice('Provider key set for this tab.');
   setSettingsNotice('Provider key is set for this tab.');
   return;
  }
  if(!local && nextToken!==token){
   setProviders([]);
   setProviderId('');
   setToken(nextToken);
  }else{
   void refreshProviders();
  }
  setShowConnect(false);
 }

 function openCustomEditor(){
  discoveredCustom.current=false;
  setProtocolDraft(customConfig?.protocol??'openai');setEndpointDraft(customConfig?.endpoint??'');setModelDraft(customConfig?.model??'');setCustomKeyDraft('');
  setCustomConsent(false);setShowCustomEditor(true);
 }
 function changeCustomProtocol(protocol:CustomProtocol){
  discoveredCustom.current=false;
  setProtocolDraft(protocol);setEndpointDraft(protocol==='anthropic'?ANTHROPIC_ENDPOINT:'https://api.openai.com/v1');
  setModelDraft(protocol==='anthropic'?(anthropicModels[0]??''):'');setCustomKeyDraft('');setCustomConsent(false);
 }
 function closeCustomEditor(){setCustomKeyDraft('');setCustomConsent(false);setShowCustomEditor(false);}
 function applyCustom(event:FormEvent){
  event.preventDefault();
  if(busy||!configuredEndpoint||!validDraftModel||!validBearer(customKeyDraft.trim())||!customConsent)return;
  setHistory([]);setDraft('');resetFiles();
  remember({favorites:[],recent:[]});
  setToken('');setActiveModel('');setNamedDraft('');setByokProvider('');setCustomConfig({protocol:protocolDraft,endpoint:configuredEndpoint,model:modelDraft.trim(),key:customKeyDraft.trim()});setProviderId(customId);
  closeCustomEditor();setNotice('Custom provider set for this tab.');setSettingsNotice('Custom provider selected. No request sent yet.');
 }

 function applyPrivacy(action:PrivacyAction,id:string|null=null){
  const api=desktopCheckpoint();
  if(!api||!privacy||busy)return false;
  try{
   const result=api.changePrivacy(action,id,privacy.revision);
   if(!result){setPrivacyError(true);setNotice('Chat storage could not be changed. Nothing was confirmed.');return false;}
   setPrivacy(result.privacy);
   setProviderId(result.snapshot.providerId);setHistory(result.snapshot.history);setDraft(result.snapshot.draft);resetFiles();
   setPrivacyRequest(null);setPrivacyError(false);
   if(action==='retry-restore')setNotice('Saved chats and draft loaded.');
   return true;
  }catch{setPrivacyError(true);return false;}
 }
 function changeProvider(id:string){
  if(privacy?.enabled&&!applyPrivacy('new'))return;
  if(isCustom&&id!==customId){remember({favorites:[],recent:[]});setCustomConfig(null);setCustomKeyDraft('');setCustomConsent(false);}
  setProviderId(id);setHistory([]);setDraft('');resetFiles();setNotice('New conversation.');
 }
 function newChat(){
  if(privacy?.enabled&&!applyPrivacy('new'))return;
  setHistory([]);setDraft('');resetFiles();setNotice('New conversation.');
 }
 function askPrivacy(action:PrivacyAction,text:string,id:string|null=null){
  setPrivacyError(false);setPrivacyRequest({action,id,text});
 }
 function closePublicSettings(){
  setTokenDraft('');setCustomConsent(false);
  setConfirmClearChat(false);
  setShowSettings(false);
 }
 function openSettings(){
  if(publicByok){
   if(!publicSettings)previousChatScroll.current=thread.current?.scrollTop??null;
   setTokenDraft('');
   setNamedDraft(activeModel);
   setKeyProvider(current=>byokProvider||current||providers.find(p=>p.id!==sharedGemini)?.id||'');
   setSettingsNotice('');
   setConfirmClearChat(false);
   setShowSettings(true);
   return;
  }
  setPrivacy(desktopCheckpoint()?.privacy()??null);
  setPrivacyRequest(null);setPrivacyError(false);setShowSettings(true);
 }
 function selectView(next:(typeof MENU)[number]){if(publicByok)closePublicSettings();setView(next);setMenu(false);if(menu)menuToggle.current?.focus();}

 return <div className={'omh-shell'+(publicByok?' public-preview':'')}>
  <aside id="workspace-navigation" ref={navigation} className={'sidebar'+(menu?' expanded':'')}>
   <div className="brand"><img src="/app-icon.webp" alt="OpenMind Harness"/><div><strong>OMH</strong><span>OPENMIND HARNESS</span></div></div>
   <div className="sidebar-label">WORKSPACE</div>
   <nav aria-label="Main navigation">
    {(renderDemo?MENU.slice(0,1):MENU).map((item,index)=><button key={item} className={!publicSettings&&view===item?'selected':''} onClick={()=>selectView(item)}>
      <span className="nav-symbol" aria-hidden>{['◇','▣','♙','☷','▤','⎇','⬡','≋','◷','✦'][index]}</span>{item}
    </button>)}
   </nav>
   <div className="sidebar-foot"><span className="small-dot"/> {publicByok?'Guest workspace':renderDemo?'Private chat demo':'Local-first runtime'}<br/><small>{renderDemo?'Chat is not saved.':'Providers remain under your control.'}</small></div>
  </aside>
  {menu&&<button className="nav-backdrop" aria-label="Close navigation" onClick={()=>setMenu(false)}/>}
  <div className="stage">
   <header className="app-header"><div className="header-left">
    <button ref={menuToggle} className="menu-toggle" aria-controls="workspace-navigation" aria-label="Toggle navigation" aria-expanded={menu} onClick={()=>setMenu(!menu)}>{publicByok?<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"><path d="M4 7h16M4 12h16M4 17h16"/></svg>:'☰'}</button>
    <img src="/app-icon.webp" alt="" className="header-logo"/>
    <strong>OpenMind Harness</strong><span className="divider">/</span><span>{publicSettings?'Settings':view}</span>
   </div><div className="header-right"><span className="status"><span className={'small-dot'+(selected?' connected':'')}/>{selected?'Model ready':'Not connected'}</span>
   <button ref={settingsTrigger} onClick={openSettings} aria-current={publicSettings?'page':undefined} className="settings-button settings-gear" aria-label="Settings" title="Settings">{publicByok?<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"><path d="M5 6h14M5 12h14M5 18h14"/><circle cx="9" cy="6" r="2" fill="var(--preview-base)"/><circle cx="15" cy="12" r="2" fill="var(--preview-base)"/><circle cx="10" cy="18" r="2" fill="var(--preview-base)"/></svg>:'⚙'}</button>
   {!publicByok&&<button onClick={()=>{setShowConnect(true);setTokenDraft('');}} className="settings-button" disabled={busy}>Connect</button>}</div></header>
   {publicSettings?<main className="web-settings" aria-labelledby="web-settings-title">
    <div className="web-settings-inner">
     <div className="web-settings-heading">
      <div><span className="eyebrow">WORKSPACE</span><h1 id="web-settings-title" tabIndex={-1} ref={webSettingsHeading}>Settings</h1></div>
      <button type="button" onClick={()=>{closePublicSettings();settingsTrigger.current?.focus({preventScroll:true});}}>Back to chat</button>
     </div>
     <section aria-labelledby="web-provider-title">
      <h2 id="web-provider-title">Providers</h2>
      <p>Open the model picker next to the attachment button to check your provider’s models using the key you apply here. No chat text is sent during discovery.</p>
      <p>{providers.some(p=>p.id===sharedGemini&&p.available)?'Use shared Gemini, or add your own provider below.':'Use your own provider key to start chatting.'}</p>
      {providers.some(p=>p.id===sharedGemini&&p.available)&&
       (providerId===sharedGemini?<span className="web-provider-status">Shared Gemini selected</span>:
        <button type="button" disabled={busy} onClick={()=>{changeProvider(sharedGemini);setSettingsNotice('Shared Gemini selected.');}}>Use shared Gemini</button>)}
      {providers.some(p=>p.id===sharedGemini&&p.available)&&<p>Shared model: <strong>{providers.find(p=>p.id===sharedGemini)?.model}</strong> (set by the host)</p>}
      <form className="web-provider-form" aria-label="Personal provider" onSubmit={event=>{event.preventDefault();if(!busy)connectWorkspace();}}>
       <label htmlFor="web-key-provider">Provider</label>
       <select id="web-key-provider" value={keyProvider} disabled={busy} onChange={e=>{setKeyProvider(e.target.value);setNamedDraft(e.target.value===byokProvider?activeModel:'');setTokenDraft('');setCustomConsent(false);setSettingsNotice('');}}>
        {providers.filter(p=>p.id!==sharedGemini).map(p=><option key={p.id} value={p.id}>{p.label}</option>)}
       </select>
       <label htmlFor="web-provider-key">Provider API key</label>
       <input id="web-provider-key" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false}
        maxLength={512} disabled={busy} value={tokenDraft} onChange={e=>{setTokenDraft(e.target.value);setNamedDraft('');}} placeholder={keyProvider===byokProvider&&token?'Using the key saved in this tab':'Paste your provider key'}/>
       {draftProvider&&<ProviderModels provider={keyProvider} label={draftProvider.label} keyValue={editingKey} allowed={allowedDraft} discover={modelOptions[keyProvider]?.discover===true} value={draftChoice} onChange={setNamedDraft} disabled={busy}/>}
       <div className="web-setting-actions">
        <button className="primary" type="submit" disabled={busy||!keyProvider||!validBearer(editingKey)||!allowedDraft.includes(draftChoice)}>Use provider</button>
        {(token||customConfig)&&<button type="button" disabled={busy} onClick={()=>{
         if(providerId===byokProvider||isCustom)changeProvider('');
         remember({favorites:[],recent:[]});setToken('');setTokenDraft('');setActiveModel('');setNamedDraft('');setByokProvider('');setCustomConfig(null);setCustomConsent(false);setSettingsNotice('Personal provider key removed.');
        }}>Forget personal key</button>}
       </div>
      </form>
      <button type="button" disabled={busy} onClick={openCustomEditor}>Custom endpoint</button>
      <p className="web-provider-feedback" role="status">{settingsNotice||((token||customConfig)?'Personal provider key is set for this tab.':'')}</p>
     </section>
     <section aria-labelledby="web-workspace-title">
      <h2 id="web-workspace-title">Workspace</h2>
      <p>Guest workspace. Chat, drafts, and personal keys clear on refresh.</p>
      <button type="button" disabled={busy||(!draft&&!history.length)} onClick={()=>setConfirmClearChat(true)}>Clear chat and draft</button>
      {confirmClearChat&&<div className="web-setting-actions" role="group" aria-label="Confirm clear chat">
       <button type="button" disabled={busy} onClick={()=>{newChat();setConfirmClearChat(false);}}>Confirm clear</button>
       <button type="button" onClick={()=>setConfirmClearChat(false)}>Cancel</button>
      </div>}
     </section>
     <section aria-labelledby="web-mcp-title">
      <h2 id="web-mcp-title">MCP</h2>
      <p>Not connected in this preview. The desktop app supports the local read-only evidence bridge.</p>
     </section>
    </div>
   </main>:view==='Chat'?<main className="chat-layout">
    <div className="chat-top">
     <div>{!publicByok&&<span className="eyebrow">{renderDemo?'OPENUI CHAT DEMO':'UNIVERSAL AI WORKSPACE'}</span>}<h1>Chat</h1></div>
     <div className="model-controls">{!publicByok&&<>
       <label htmlFor="chat-provider">Model</label>
       <select id="chat-provider" value={providerId} onChange={e=>changeProvider(e.target.value)} disabled={busy}>
        <option value="">Choose a provider</option>
        {providers.map(p=><option key={p.id} value={p.id} disabled={!p.available}>{p.label}{!p.available?(p.id==='ollama'?' · configure local model':' · configure key'):''}</option>)}
       </select>
      </>}
       <button onClick={newChat} disabled={busy} title="New chat">+ New</button>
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
       <div className="suggestions">{(publicByok?['Plan a project','Review code','Explain an idea']:['Plan a project','Review some code','Explain a concept']).map(x=><button key={x} onClick={()=>setDraft(x)}>{x}{publicByok&&<svg className="suggestion-arrow" aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15"><path d="M3 9 9 3M4 3h5v5"/></svg>}</button>)}</div>
     </div>:<div className="messages">{history.map((m,i)=><article className={'message '+m.role} key={i}>
       <span className={publicByok&&m.role==='assistant'?'message-role assistant-byline':'message-role'}>
        {publicByok&&m.role==='assistant'&&<ChatOrb variant="purple" drifting={i===latestAssistant}/>}{m.role==='user'?'YOU':(selected?.label??'ASSISTANT').toUpperCase()}
       </span>
       {m.incomplete&&m.role==='assistant'&&<span className="message-role">Incomplete reply</span>}
       <div>{m.role==='assistant'?<AssistantReply text={m.content} streaming={Boolean(m.incomplete)||(busy&&i===history.length-1)} onCompose={setDraft}/>:<p>{m.content}</p>}</div>
       {publicByok&&m.role==='assistant'&&!m.incomplete&&!(busy&&i===history.length-1)&&<ReplyDownloads text={m.content}/>}
       {publicByok&&Boolean(m.attachments?.length)&&m.attachments&&<FileChips files={m.attachments}/>}
      </article>)}</div>}
     {busy&&publicByok&&waitingForReply&&<div className="messages">
      <div className="message assistant assistant-waiting" role="status">
       <span className="message-role assistant-byline"><ChatOrb variant="purple" active/>{(selected?.label??'ASSISTANT').toUpperCase()}</span>
       <span className="sr-only">Thinking…</span>
      </div>
     </div>}
     {busy&&!publicByok&&<div className="typing" role="status"><span className="pulse"/> Working on your reply…</div>}
    </section>
    <div className="chat-bottom">
     <p className="notice" role="status">{notice}</p>
     <form className={'composer'+(publicByok?' liquid-composer':'')} aria-busy={publicByok?busy:undefined} onSubmit={submit}>
       {publicByok&&fileError&&<p className="file-error" role="alert">{fileError}</p>}
       {publicByok&&files.length>0&&<FileChips files={files} locked={readingFiles||busy} remove={i=>setFiles(files.filter((_,j)=>j!==i))}/>}
       <div className={publicByok?'liquid-compose-input':undefined}>
        {publicByok&&<ChatOrb variant="black"/>}
        <label htmlFor="message" className="sr-only">Send a message</label>
        <textarea id="message" value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={keyDown} rows={2} maxLength={8000} placeholder="Message OpenMind Harness…" />
       </div>
       <div className="compose-row"><div className="file-actions">{publicByok&&!isCustom&&<FileTools key={fileSession} files={files} onFiles={setFiles} onLoading={setReadingFiles} onError={setFileError} disabled={busy}/>}{publicByok?
         <ChatModels connections={[...connections,...customConnection]} current={providerId} disabled={busy||readingFiles}
          hasContext={Boolean(draft||history.length||files.length)} onChoose={chooseChatModel} onSettings={openSettings}
          preferences={preferences} remember={remember}/>:
         <span>{(selected?selected.model:'Select a provider to begin')+' · Shift+Enter for a new line'}</span>}</div>
        {busy?<button type="button" onClick={event=>{event.preventDefault();abort.current?.abort();}}>Stop</button>:
       <button type="submit" disabled={!selected||readingFiles||(!draft.trim()&&!files.length)}>Send ↑</button>}</div>
     </form>
     <div className="privacy-note">{isCustom?(customConfig?.protocol==='anthropic'?'Text only: your chat and personal API key pass through Render over HTTPS to the official Anthropic Messages API when you Send. Harness does not save the key.':'Text only: your chat and Bearer key are sent directly to '+(customConfig?new URL(customConfig.endpoint).origin:'your configured provider')+' when you Send. The key is not saved.'):publicByok?'Your key stays in this tab and is sent through the server only for your request. It is not saved. Files are sent only when you send a message. Attachment limit: 1 MiB per conversation request.':'Keys stay on your server. Messages are sent only to the provider you select.'}</div>
     {privacy?.restoreBlocked&&<p role="alert">Saved chats could not be loaded. Open Settings to retry.</p>}
     {checkpointError&&<p role="alert">Chat recovery checkpoint unavailable. Recent text may not survive a renderer restart.</p>}
    </div>
   </main>:<RuntimeView view={view} token={token} local={local} onConnect={()=>setShowConnect(true)}/>}
  </div>
  {publicByok&&showCustomEditor&&<Modal title="custom-title" onDismiss={closeCustomEditor}>
   <form className="connect-dialog custom-provider-dialog" onSubmit={applyCustom} aria-labelledby="custom-title">
    <button type="button" className="close-dialog" aria-label="Close" onClick={closeCustomEditor}>×</button>
    <h2 id="custom-title">Custom endpoint</h2>
    <label htmlFor="custom-protocol">API protocol</label>
    <select id="custom-protocol" disabled={busy} value={protocolDraft} onChange={e=>changeCustomProtocol(e.target.value==='anthropic'?'anthropic':'openai')}>
     <option value="openai">OpenAI-compatible · Chat Completions</option>
     <option value="anthropic">Anthropic · Messages (via Render)</option>
    </select>
    <p>{protocolDraft==='anthropic'?'Official Claude Messages API only. Requests use the existing Render adapter; use a limited-scope personal key.':'OpenAI-compatible text chat. Use a limited-scope personal key. '+(approvedOrigins.length?'Approved API origins: '+approvedOrigins.join(', '):'This preview has no approved custom API origins yet. Your endpoint requires host approval.')}</p>
    <label htmlFor="custom-endpoint">HTTPS endpoint URL</label>
    <input id="custom-endpoint" type="url" inputMode="url" autoComplete="off" maxLength={500} disabled={busy} value={endpointDraft} onChange={e=>{setEndpointDraft(e.target.value);setCustomKeyDraft('');setModelDraft('');setCustomConsent(false);}} placeholder={protocolDraft==='anthropic'?ANTHROPIC_ENDPOINT:"https://provider.example.com/v1"}/>
    <label htmlFor="custom-model">Model ID</label>
    {protocolDraft==='anthropic'?<select id="custom-model" disabled={busy} value={modelDraft} onChange={e=>{discoveredCustom.current=false;setModelDraft(e.target.value);setCustomConsent(false);}}>
     <option value="">Choose a Claude model</option>
     {anthropicModels.map(model=><option key={model} value={model}>{model} (legacy)</option>)}
    </select>:<input id="custom-model" autoComplete="off" spellCheck={false} maxLength={160} disabled={busy} value={modelDraft} onChange={e=>{discoveredCustom.current=false;setModelDraft(e.target.value);setCustomConsent(false);}} placeholder="Provider model ID"/>}
    <label htmlFor="custom-key">{protocolDraft==='anthropic'?'Anthropic API key':'Bearer API key'}</label>
    <input id="custom-key" type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={512} disabled={busy} value={customKeyDraft} onChange={e=>{if(discoveredCustom.current){setModelDraft('');discoveredCustom.current=false;}setCustomKeyDraft(e.target.value);setCustomConsent(false);}} placeholder="Paste your provider key"/>
    {configuredEndpoint&&<ProviderModels provider={protocolDraft==='anthropic'?ANTHROPIC_PROVIDER:'custom'} label={protocolDraft==='anthropic'?'Anthropic':'your custom provider'} custom={protocolDraft==='openai'} endpoint={protocolDraft==='openai'?configuredEndpoint:undefined} origins={approvedOrigins} keyValue={customKeyDraft.trim()} discover value={modelDraft} restrict={protocolDraft==='anthropic'?anthropicModels:undefined} disabled={busy} onChange={id=>{if(protocolDraft!=='anthropic'||anthropicModels.includes(id)){discoveredCustom.current=true;setModelDraft(id);setCustomConsent(false);}}} />}
    {endpointDraft&&!configuredEndpoint&&<p role="status">{protocolDraft==='anthropic'?'Enter the official Anthropic HTTPS Messages endpoint.':'Enter an approved public HTTPS origin and canonical API path.'}</p>}
    {configuredEndpoint&&<p>{protocolDraft==='anthropic'?'Send requests via Render to '+configuredEndpoint+'. Harness does not save your key.':'Send requests directly to '+configuredEndpoint+'. Your provider must allow browser access (CORS).'}</p>}
    <p>Opening the chat picker checks models with this key at the approved provider. Changing models starts a new conversation.</p>
    <label htmlFor="custom-consent" className="custom-provider-consent"><input id="custom-consent" type="checkbox" disabled={busy||!configuredEndpoint} checked={customConsent} onChange={e=>setCustomConsent(e.target.checked)}/> {protocolDraft==='anthropic'?'I authorize sending my chat text and personal key through Render over HTTPS to the official Anthropic Messages API when I press Send. Harness does not save the key. Provider charges may apply.':'I authorize sending chat text and my Bearer key directly to this endpoint when I press Send. Provider charges may apply.'}</label>
    <div className="dialog-actions">
     <button type="button" onClick={closeCustomEditor}>Cancel</button>
     <button className="primary" type="submit" disabled={busy||!configuredEndpoint||!validDraftModel||!validBearer(customKeyDraft.trim())||!customConsent}>Use endpoint</button>
    </div>
   </form>
  </Modal>}
  {showConnect&&!publicByok&&<Modal title="connect-title" onDismiss={()=>setShowConnect(false)}>
    <section className="connect-dialog">
      <button className="close-dialog" aria-label="Close" onClick={()=>setShowConnect(false)}>×</button>
      <img src="/app-icon.webp" alt="" width="44" height="44"/>
      <h2 id="connect-title">Connect your workspace</h2>
      <p>{local?'This local OMH session reads credentials from the server environment.':'Enter your dashboard access token. This is not your provider API key and is kept only in this browser tab.'}</p>
      {!local&&<><label htmlFor="access-token">Dashboard access token</label><input id="access-token" type="password" autoComplete="off" value={tokenDraft} onChange={e=>setTokenDraft(e.target.value)} placeholder="Paste OMH_WEB_ACCESS_TOKEN"/></>}
      <div className="dialog-actions"><button onClick={()=>setShowConnect(false)}>Cancel</button>
       <button className="primary" disabled={busy} onClick={connectWorkspace}>{local?'Refresh providers':'Connect'}</button></div>
    </section>
   </Modal>}
  {showSettings&&!publicByok&&<Modal title="settings-title" onDismiss={()=>setShowSettings(false)}>
    <section className="connect-dialog settings-dialog">
      <button className="close-dialog" aria-label="Close" onClick={()=>setShowSettings(false)}>×</button>
      <h2 id="settings-title">Settings</h2>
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
         {chat.id!==privacy.activeId&&<button disabled={busy} onClick={()=>{if(applyPrivacy('open',chat.id))setShowSettings(false);}} aria-label={'Open '+chat.title}>Open</button>}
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
      <h3>Providers</h3>
      {providers.length===0?<p>No providers loaded yet. Connect to load your configured models.</p>:<ul className="settings-providers">
        {providers.map(p=><li key={p.id}><strong>{p.label}</strong><span>{p.model}</span><em>{p.available?'Configured':p.id==='ollama'?'Set OMH_OLLAMA_MODEL':'Needs API key'}</em></li>)}
      </ul>}
      {!local&&<><h3>Access token</h3><p>{token?'A dashboard access token is set for this tab.':'No dashboard access token set for this tab.'}</p>
      <div className="dialog-actions"><button onClick={()=>{setShowSettings(false);setShowConnect(true);setTokenDraft('');}}>Enter access token</button></div></>}
      <div className="dialog-actions"><button className="primary" onClick={()=>setShowSettings(false)}>Done</button></div>
    </section>
   </Modal>}
 </div>;
}
