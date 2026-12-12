'use strict';
// OpenMind Harness — cross-platform desktop shell.
// Only the bundled 127.0.0.1 dashboard is loaded into the renderer.
const {app,BrowserWindow,Menu,shell,dialog,nativeImage,ipcMain,safeStorage}=require('electron');
const {spawn}=require('node:child_process');
const {randomUUID,randomBytes}=require('node:crypto');
const {join,resolve}=require('node:path');
const {mkdirSync,existsSync,rmSync,openSync,closeSync,fsyncSync,writeFileSync,readFileSync,renameSync,lstatSync,unlinkSync}=require('node:fs');
const {writeFile,readFile}=require('node:fs/promises');
const {pathToFileURL}=require('node:url');
const {createInterface}=require('node:readline');

const {createAttachmentVault,EXTENSIONS}=require('./attachments.cjs');
const attachmentVault=createAttachmentVault();
const {openFileLibrary}=require('./file-library.cjs');
const {extractInWorker}=require('./document-worker.cjs');
const {validateShareRequest,prepareDocumentMessage}=require('./document-context.cjs');
const {createPythonExecution}=require('./python-execution.cjs');
const {windowsPython}=require('./python-wasi-runtime.cjs');
const {openPythonAudit}=require('./python-audit.cjs');
let pythonBroker;
let pythonBackend;
let pythonReady;
let pythonAudit;
let sharingDocuments=false;
let shareEpoch=0;
let savingLibrary=false;
function documentLibrary(path=join(app.getPath('userData'),'file-library.v1')){
 return openFileLibrary(path,{
  available:checkpointEncryptionAvailable,
  encrypt:value=>safeStorage.encryptString(value),
  decrypt:value=>safeStorage.decryptString(value)
 });
}
function pythonJournal(){
 if(!checkpointEncryptionAvailable())throw Error('Secure Python audit unavailable');
 if(pythonAudit)return pythonAudit;
 const directory=join(app.getPath('userData'),'python-run-audit');
 const keyPath=join(app.getPath('userData'),'python-audit-key.v1');
 let key, fd;
 try{
  try{
   const info=lstatSync(keyPath);
   if(!info.isFile()||info.nlink!==1||info.size<1||info.size>8192||
      (process.platform==='linux'&&(info.mode&0o077)!==0))throw Error('Invalid Python audit key');
   const sealed=safeStorage.decryptString(readFileSync(keyPath));
   if(!/^[0-9a-f]{64}$/.test(sealed))throw Error('Invalid Python audit key');
   key=Buffer.from(sealed,'hex');
   pythonAudit=openPythonAudit({directory,key});
  }catch(error){
   if(error.code!=='ENOENT'||existsSync(directory))throw error;
   key=randomBytes(32);
   fd=openSync(keyPath,'wx',0o600);
   writeFileSync(fd,safeStorage.encryptString(key.toString('hex')));
   fsyncSync(fd);
   closeSync(fd);
   fd=undefined;
   pythonAudit=openPythonAudit({directory,key,create:true});
  }
  return pythonAudit;
 }finally{
  key?.fill(0);
  if(fd!==undefined)closeSync(fd);
 }
}
function getPythonBroker(){
 if(pythonBroker)return pythonBroker;
 if(!pythonBackend||!checkpointEncryptionAvailable())return null;
 pythonBroker=createPythonExecution({
  authorize:isWorkspaceSender,
  approve:async({bytes,digest})=>{
   const prompt=await dialog.showMessageBox(windowRef,{
    type:'question',title:'Run Python locally?',message:'Run the code shown in Settings one time?',
    detail:'Only this reviewed script will run. It will not access saved files, credentials, or the network.\n\nCode size: '+bytes+' bytes\nSHA-256: '+digest,
    buttons:['Cancel','Run Python'],defaultId:0,cancelId:0,noLink:true
   });
   return prompt.response===1;
  },
  audit:{append:event=>pythonJournal().append(event)},
  execute:pythonBackend,
  platform:process.platform
 });
 return pythonBroker;
}
ipcMain.handle('omh:python:available',async(event,...args)=>{
 if(args.length||!isWorkspaceSender(event))return false;
 await pythonReady;
 return isWorkspaceSender(event)&&Boolean(getPythonBroker());
});
ipcMain.handle('omh:python:run',(event,request,...args)=>{
 if(args.length||!isWorkspaceSender(event))return {status:'denied'};
 return getPythonBroker()?.run(event,request)??{status:'unavailable'};
});
ipcMain.handle('omh:python:stop',(event,...args)=>args.length===0&&isWorkspaceSender(event)&&Boolean(pythonBroker?.cancel(event)));
async function initializePython(){
 // Only packaged, hash-verified capability hosts are eligible on Windows.
 // Neither the standalone LPAC probe nor a host Python executable is a fallback.
 if(process.platform==='win32'){
  if(!app.isPackaged)return;
  try{
   const execute=windowsPython(join(process.resourcesPath,'python-wasi-runtime'),join(__dirname,'python-wasi-manifest.json'));
   const probe=await execute('print(42)\n');
   if(probe.stdout.trim()==='42'&&!probe.stderr){
    pythonBackend=execute;
    console.info('OMH_WINDOWS_PYTHON_READINESS=ready');
   }else console.info('OMH_WINDOWS_PYTHON_READINESS=unexpected-probe-output', JSON.stringify({
    stdoutMatches:probe.stdout.trim()==='42',
    stdoutBytes:Buffer.byteLength(probe.stdout),
    stderrBytes:Buffer.byteLength(probe.stderr)
   }));
  }catch(error){
   // Fixed categories only: no source, host paths or arbitrary process output.
   const code=error?.code;
   const kind=['ENOENT','ENOTDIR','EACCES','EPERM','PYTHON_TIMEOUT','PYTHON_LIMIT','PYTHON_START','PYTHON_FAILED'].includes(code)?code:
    error?.message==='WASI runtime verification failed'?'bundle-inventory-mismatch':'bundle-or-probe-error';
   const childStatus=Number.isSafeInteger(error?.childStatus)?' child-exit='+error.childStatus:'';
   const childStage=typeof error?.childStage==='string'?' stage='+error.childStage:'';
   console.info('OMH_WINDOWS_PYTHON_READINESS='+kind+childStatus+childStage);
  }
  return;
 }
 if(process.platform!=='linux')return;
 try{
  const backend=await import(pathToFileURL(join(runtimeFolder(),'modules','python-sandbox.mjs')).href);
  await backend.verifyPythonSandboxStartup();
  pythonBackend=backend.executeIsolatedPython;
 }catch{ /* unavailable remains false */ }
}
function libraryFailure(error){
 return {status:error?.message==='secure-storage-unavailable'?'storage-unavailable':'unavailable'};
}

let windowRef;
let runtime;
let dashboardURL;
let quitting=false;
let rendererCrashCount=0;
let secondInstanceCount=0;
// Checkpoints belong to the Electron profile, not the transient runtime port.
let chatCheckpoint=null;
let checkpointBlocked=false;
let savingChats=false;
let activeChatId=randomUUID();
let archivedChats=new Map();
let checkpointRevision=0;
let checkpointWarningShown=false;
function reportCheckpointPersistence(durable){
 if(durable){checkpointWarningShown=false;return;}
 if(checkpointWarningShown||!windowRef||windowRef.isDestroyed())return;
 checkpointWarningShown=true;
 void dialog.showMessageBox(windowRef,{type:'warning',title:'Conversation storage unavailable',message:'Conversation changes are retained in memory only.',detail:'Recent messages and drafts may be lost when you quit. Existing saved data has not been cleared. Check your operating system secure storage and disk permissions.'}).catch(()=>console.error('OMH checkpoint warning could not be displayed'));
}
function checkpointPath(){return join(app.getPath('userData'),'chat-checkpoint.v1');}
function checkpointEncryptionAvailable(){
 return safeStorage.isEncryptionAvailable() &&
  (process.platform!=='linux'||['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(safeStorage.getSelectedStorageBackend()));
}
// Keep failure categories independent of OS error messages, paths and chat content.
function loadChatCheckpoint(){
 let stage='profile';
 try{
  const path=checkpointPath();
  stage='stat';
  const info=lstatSync(path);
  if(!info.isFile()||info.nlink!==1||info.size>16000000)return 'invalid-file';
  stage='secure-storage';
  if(!checkpointEncryptionAvailable())return stage;
  stage='read';
  const encrypted=readFileSync(path);
  stage='decrypt';
  const plaintext=safeStorage.decryptString(encrypted);
  stage='invalid-content';
  const stored=JSON.parse(plaintext);
  // Older files have no affirmative consent. Leave them untouched and hidden.
  if(stored?.version!==2||stored?.consent!==true)return 'no-consent';
  const snapshot=validatedChatCheckpoint(stored.active);
  const list=stored.archived;
  const idOk=id=>typeof id==='string'&&/^[0-9a-f-]{36}$/.test(id);
  if(!snapshot||!idOk(stored.activeId)||!Array.isArray(list)||list.length>24)return stage;
  const restored=new Map();
  for(const item of list){
   if(!Array.isArray(item)||item.length!==2||!idOk(item[0])||item[0]===stored.activeId||restored.has(item[0]))return stage;
   const validated=validatedChatCheckpoint(item[1]);
   if(!validated)return stage;
   restored.set(item[0],validated);
  }
  savingChats=true;
  activeChatId=stored.activeId;
  archivedChats=restored;
  chatCheckpoint=snapshot;
  checkpointBlocked=false;
  return 'restored';
 }catch(error){
  return stage==='stat'&&error.code==='ENOENT'?'missing':stage;
 }
}
async function restoreChatCheckpoint(){
 let result=loadChatCheckpoint();
 if(result==='missing'||result==='no-consent'||result==='restored')return;
 checkpointBlocked=true;
 // An existing file that disappears during recovery must stay protected.
 for(const waitMs of [150,450]){
  if(!['profile','stat','read','secure-storage','decrypt'].includes(result))break;
  await new Promise(resolve=>setTimeout(resolve,waitMs));
  result=loadChatCheckpoint();
  if(result==='restored')return;
 }
 console.error('OMH checkpoint restore failed ('+result+'); existing file preserved');
}
function persistChatCheckpoint(snapshot){
 let fd,temporary;
 try{
  if(checkpointBlocked||!checkpointEncryptionAvailable())return false;
  mkdirSync(app.getPath('userData'),{recursive:true,mode:0o700});
  const path=checkpointPath();
  temporary=path+'.'+randomUUID()+'.tmp';
  const encoded=JSON.stringify(snapshot);
  if(Buffer.byteLength(encoded)>4000000)return false;
  const encrypted=safeStorage.encryptString(encoded);
  if(encrypted.length>16000000)return false;
  fd=openSync(temporary,'wx',0o600);
  writeFileSync(fd,encrypted);
  fsyncSync(fd);
  closeSync(fd);fd=undefined;
  renameSync(temporary,path);
  return true;
 }catch{
  console.error('OMH checkpoint persistence failed');
  return false;
 }finally{
  if(fd!==undefined)try{closeSync(fd);}catch{}
  if(temporary)try{unlinkSync(temporary);}catch{}
 }
}
function isWorkspaceSender(event){
 const target=windowRef;
 if(quitting||!dashboardURL||!target||target.isDestroyed()||event.sender!==target.webContents)return false;
 const sender=event.senderFrame;
 const main=target.webContents.mainFrame;
 // WebFrameMain wrappers are not guaranteed to preserve JS object identity.
 // Compare the native frame identity, and independently require the exact
 // committed local workspace URL on both frames. No subframe or recovery
 // document may access the checkpoint.
 return Boolean(sender&&main&&Number.isInteger(sender.processId)&&
  Number.isInteger(sender.routingId)&&sender.processId===main.processId&&
  sender.routingId===main.routingId&&sender.parent===null&&
  sender.url===dashboardURL+'/'&&main.url===dashboardURL+'/');
}
function validatedChatCheckpoint(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).sort().join(',')!=='draft,history,providerId'||
    typeof value.draft!=='string'||value.draft.length>8000||
    typeof value.providerId!=='string'||value.providerId.length>128||
    !Array.isArray(value.history)||value.history.length>256)return null;
 const history=[];
 let length=value.draft.length;
 for(const message of value.history){
  if(!message||typeof message!=='object'||Array.isArray(message)||
     Object.keys(message).some(k=>!['role','content','incomplete','localOnly','sourceIds'].includes(k))||
     !['user','assistant'].includes(message.role)||typeof message.content!=='string'||
     message.content.length>128000||
     (message.incomplete!==undefined&&typeof message.incomplete!=='boolean')||
     (message.localOnly!==undefined&&typeof message.localOnly!=='boolean'))return null;
  const sources=message.sourceIds;
  if(sources!==undefined&&(message.role!=='assistant'||message.localOnly!==true||
     !Array.isArray(sources)||sources.length<1||sources.length>3||new Set(sources).size!==sources.length||
     sources.some(id=>typeof id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))))return null;
  length+=message.content.length;
  if(length>1000000)return null;
  history.push({role:message.role,content:message.content,...(message.incomplete?{incomplete:true}:{}),...(message.localOnly?{localOnly:true}:{}),...(sources?{sourceIds:[...sources]}:{})});
 }
 return {providerId:value.providerId,draft:value.draft,history};
}
const emptyChat=()=>({providerId:'',draft:'',history:[]});
const hasChat=snapshot=>Boolean(snapshot&&(snapshot.draft||snapshot.history.length));
function privacyState(){
 return {enabled:savingChats,restoreBlocked:checkpointBlocked,revision:checkpointRevision,activeId:activeChatId,
  conversations:savingChats?[...archivedChats,...(hasChat(chatCheckpoint)?[[activeChatId,chatCheckpoint]]:[])]
   .map(([id,snapshot])=>({id,title:(snapshot.history.find(m=>m.role==='user')?.content||snapshot.draft||'Conversation').slice(0,80)})):[]};
}
function envelope(active,activeId=activeChatId,archived=archivedChats){
 return {version:2,consent:true,active:active||emptyChat(),activeId,archived:[...archived]};
}
function removeSavedFile(){
 try{unlinkSync(checkpointPath());return true;}
 catch(error){return error.code==='ENOENT';}
}
function changeChatPrivacy(command,id,revision){
 if(revision!==checkpointRevision)return null;
 if(command==='retry-restore'){
  if(!checkpointBlocked||loadChatCheckpoint()!=='restored')return null;
 }else if(command==='enable'){
  if(!savingChats){
   // Preserve unreadable existing data unless the user explicitly deletes it.
   if(!persistChatCheckpoint(envelope(chatCheckpoint)))return null;
   savingChats=true;
  }
 }else if(command==='disable'||command==='delete-all'){
  if(command==='delete-all'&&savingChats){
   const nextId=randomUUID();
   if(!persistChatCheckpoint(envelope(emptyChat(),nextId,new Map())))return null;
   activeChatId=nextId;
  }else{
   if(!removeSavedFile())return null;
   checkpointBlocked=false;
   savingChats=false;
   activeChatId=randomUUID();
  }
  archivedChats=new Map();
  chatCheckpoint=emptyChat();
 }else if(command==='new'||command==='open'||command==='delete'){
  if(!savingChats)return null;
  const next=new Map(archivedChats);
  let nextId=activeChatId, nextActive=chatCheckpoint||emptyChat();
  if(command==='delete'){
   if(id===activeChatId){nextId=randomUUID();nextActive=emptyChat();}
   else if(!next.delete(id))return null;
  }else{
   if(command==='open'&&!next.has(id))return null;
   if(hasChat(nextActive))next.set(activeChatId,nextActive);
   if(command==='open'){nextActive=next.get(id);next.delete(id);nextId=id;}
   else {nextActive=emptyChat();nextId=randomUUID();}
  }
  if(next.size>24||!persistChatCheckpoint(envelope(nextActive,nextId,next)))return null;
  activeChatId=nextId;
  archivedChats=next;
  chatCheckpoint=nextActive;
 }else return null;
 checkpointRevision++;
 return {privacy:privacyState(),snapshot:chatCheckpoint||emptyChat()};
}
ipcMain.handle('omh:attachments:pick',(event,...args)=>{
 if(args.length||!isWorkspaceSender(event))return {status:'denied'};
 // Bind a pending picker to the original document as well as the WebContents.
 return attachmentVault.pick(async()=>{
  const selection=await dialog.showOpenDialog(windowRef,{
   title:'Attach files',properties:['openFile','multiSelections'],
   filters:[{name:'Documents and text data',extensions:[...EXTENSIONS]}]
  });
  return selection.canceled?[]:selection.filePaths;
 },()=>isWorkspaceSender(event));
});
ipcMain.handle('omh:attachments:remove',(event,id)=>isWorkspaceSender(event)&&attachmentVault.remove(id));
ipcMain.handle('omh:attachments:clear',event=>{
 if(!isWorkspaceSender(event))return false;
 attachmentVault.clear();shareEpoch++;
 return true;
});
ipcMain.handle('omh:files:list',event=>{
 if(!isWorkspaceSender(event))return {status:'denied'};
 try{return {status:'ok',files:documentLibrary().list()};}catch(error){return libraryFailure(error);}
});
ipcMain.handle('omh:files:search',(event,query,...extra)=>{
 if(!isWorkspaceSender(event)||extra.length)return {status:'denied'};
 try{
  const files=documentLibrary().search(query);
  return files?{status:'ok',files}:{status:'invalid-search'};
 }catch(error){return libraryFailure(error);}
});
ipcMain.handle('omh:files:preview',(event,id)=>{
 if(!isWorkspaceSender(event))return {status:'denied'};
 try{return {status:'ok',file:documentLibrary().preview(id)};}catch(error){return libraryFailure(error);}
});
ipcMain.handle('omh:files:remove',(event,id)=>{
 if(!isWorkspaceSender(event))return {status:'denied'};
 try{
  const removed=documentLibrary().remove(id);
  if(removed)shareEpoch++;
  return {status:removed?'ok':'missing'};
 }catch(error){return libraryFailure(error);}
});
ipcMain.handle('omh:files:save',async(event,id)=>{
 if(!isWorkspaceSender(event)||!attachmentVault.has(id))return {status:'denied'};
 if(savingLibrary)return {status:'busy'};
 if(!checkpointEncryptionAvailable())return {status:'storage-unavailable'};
 savingLibrary=true;
 let selected;
 try{
  const confirmation=await dialog.showMessageBox(windowRef,{
   type:'question',title:'Save to File Library?',message:'Keep an encrypted copy of the extracted text on this device?',
   detail:'The original file stays where it is. This won’t send anything to a provider or change your chat privacy setting.',
   buttons:['Cancel','Save locally'],defaultId:0,cancelId:0,noLink:true
  });
  if(confirmation.response!==1)return {status:'cancelled'};
  if(!isWorkspaceSender(event)||(selected=attachmentVault.copy(id))===null)return {status:'denied'};
  const {bytes,...metadata}=selected;
  let text;
  try{text=await extractInWorker(metadata.type,bytes);}catch{return {status:'unreadable'};}
  if(!text.trim())return {status:'no-text'};
  if(!isWorkspaceSender(event)||!attachmentVault.has(id))return {status:'denied'};
  return {status:'ok',file:documentLibrary().save({...metadata,text})};
 }catch(error){return libraryFailure(error);}
 finally{selected?.bytes.fill(0);savingLibrary=false;}
});
ipcMain.handle('omh:files:approve-send',async(event,value)=>{
 if(!isWorkspaceSender(event))return {status:'denied'};
 const request=validateShareRequest(value);
 if(!request)return {status:'denied'};
 if(sharingDocuments)return {status:'busy'};
 const started=shareEpoch;
 sharingDocuments=true;
 try{
  const files=request.ids.map(id=>documentLibrary().preview(id));
  const prepared=prepareDocumentMessage(request,files);
  if(!prepared)return {status:'missing'};
  if(prepared.status!=='ready')return {status:prepared.status};
  const result=await dialog.showMessageBox(windowRef,{
   type:'question',title:'Share document text?',
   message:'Share the listed excerpts with provider “'+request.provider+'” for this message?',
   detail:prepared.confirmation+'\n\nOriginal files stay local. The provider receives these excerpts and may quote them in its response. This document turn stays out of future provider requests. Local saving follows your chat settings.',
   buttons:['Cancel','Share and send'],defaultId:0,cancelId:0,noLink:true
  });
  if(result.response!==1)return {status:'cancelled'};
  if(!isWorkspaceSender(event)||started!==shareEpoch)return {status:'denied'};
  return {status:'ok',content:prepared.content};
 }catch(error){return libraryFailure(error);}
 finally{sharingDocuments=false;}
});
ipcMain.on('omh:chat-checkpoint:read',event=>{
 event.returnValue=isWorkspaceSender(event)?chatCheckpoint:null;
});
ipcMain.on('omh:chat-checkpoint:privacy',event=>{
 event.returnValue=isWorkspaceSender(event)?privacyState():null;
});
ipcMain.on('omh:chat-checkpoint:change-privacy',(event,command,id,revision)=>{
 const result=isWorkspaceSender(event)?changeChatPrivacy(command,id,revision):null;
 if(result&&['new','open','delete','delete-all','disable','retry-restore'].includes(command)){attachmentVault.clear();shareEpoch++;pythonBroker?.invalidate();}
 event.returnValue=result;
});
ipcMain.on('omh:chat-checkpoint:write',(event,value,revision)=>{
 let accepted=false;
 if(isWorkspaceSender(event)){
  const snapshot=validatedChatCheckpoint(value);
  if(snapshot!==null&&revision===checkpointRevision){
   chatCheckpoint=snapshot;
   accepted=true; // Memory recovery works even when durable storage fails.
   if(savingChats)reportCheckpointPersistence(persistChatCheckpoint(envelope(snapshot)));
  }else if(process.env.OMH_DESKTOP_SCREENSHOT_DIR)console.error('OMH checkpoint rejected: invalid or stale snapshot');
 }else if(process.env.OMH_DESKTOP_SCREENSHOT_DIR)console.error('OMH checkpoint rejected: unauthorized frame');
 event.returnValue=accepted;
});
const RECOVERY_URL='data:text/html;charset=UTF-8,'+encodeURIComponent(
 '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{background:#06051a;color:#e9dcff;font:16px system-ui;display:grid;place-items:center;min-height:95vh;margin:0}main{max-width:36rem;padding:24px;text-align:center}h1{color:#bb86fc}</style><main><h1>OpenUI unavailable</h1><p>Use File → Retry OpenUI to reopen the local workspace. The runtime is not reset. The last stable chat checkpoint can be restored; in-progress replies may be lost.</p></main>'
);
const RUNTIME_RECOVERY_URL='data:text/html;charset=UTF-8,'+encodeURIComponent(
 '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{background:#06051a;color:#e9dcff;font:16px system-ui;display:grid;place-items:center;min-height:95vh;margin:0}main{max-width:36rem;padding:24px;text-align:center}h1{color:#bb86fc}</style><main><h1>Local runtime unavailable</h1><p>Quit and restart OpenMind Harness to reconnect. The previous workspace address is no longer trusted. Your last saved chat checkpoint has not been cleared.</p></main>'
);
function showRendererRecovery(target){
 if(quitting||!target||target.isDestroyed())return;
 const recoveryURL=dashboardURL?RECOVERY_URL:RUNTIME_RECOVERY_URL;
 if(target.webContents.getURL()===recoveryURL)return;
 void target.loadURL(recoveryURL).catch(error=>{
  if(!quitting&&!target.isDestroyed())showFailure('OpenUI recovery could not load: '+error.message);
 });
}
function retryOpenUI(target=windowRef){
 if(!target||target.isDestroyed()||quitting||!dashboardURL)return;
 void target.loadURL(dashboardURL).catch(error=>{
  if(error.code!=='ERR_ABORTED')showRendererRecovery(target);
 });
}
const runtimeFolder=()=>app.isPackaged?join(process.resourcesPath,'omh-runtime'):resolve(__dirname,'..');
function startRuntime(){
 const root=runtimeFolder();
 const dashboard=join(root,'scripts','omh-dashboard.mjs');
 if(!existsSync(dashboard))throw Error('Bundled OMH dashboard entry is missing');
 const workspace=process.env.OMH_WORKSPACE||join(app.getPath('userData'),'workspace');
 mkdirSync(workspace,{recursive:true});
 const env={...process.env,OMH_WORKSPACE:workspace,OMH_STATE_DIR:process.env.OMH_STATE_DIR||join(workspace,'.omh'),OMH_DASHBOARD_PORT:'0',ELECTRON_RUN_AS_NODE:'1',OMH_DESKTOP_PINNED_MCP:'1'};
 // The Electron binary can run its bundled Node runtime as an isolated child.
 // No shell or external remote host is used.
 const child=spawn(process.execPath,[dashboard],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
 runtime=child;
 const output=createInterface({input:child.stdout});
 let ready=false;
 output.on('line',line=>{
  const match=/^OpenMind Harness dashboard at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
  if(!match||ready||quitting||runtime!==child||child.exitCode!==null||child.signalCode!==null)return;
  ready=true;
  dashboardURL=match[1];
  retryOpenUI();
 });
 child.stderr.on('data',data=>process.stderr.write('[OMH] '+String(data).slice(0,2000)));
 const revokeRuntime=message=>{
  if(runtime!==child)return;
  // Revoke IPC and navigation trust before any recovery navigation. A
  // stale loopback port can be reused by an unrelated local process.
  runtime=null;
  dashboardURL=undefined;
  output.close();
  if(quitting)return;
  if(!ready){showFailure(message);return;}
  console.error('OMH local runtime unavailable; workspace trust revoked');
  showRendererRecovery(windowRef);
 };
 child.on('error',()=>revokeRuntime('The OMH runtime could not start.'));
 child.on('exit',()=>revokeRuntime('The local OMH runtime exited before startup.'));
}
function showFailure(message){
 if(process.env.OMH_DESKTOP_SCREENSHOT_DIR){console.error(message);app.exit(1);return;}
 if(!windowRef||windowRef.isDestroyed())return;
 void dialog.showMessageBox(windowRef,{type:'error',title:'OMH runtime unavailable',message,detail:'Use File > Retry OpenUI after fixing the problem, or restart OpenMind Harness.'});
}
const recoveringContents=new WeakSet();
function recoverRenderer(contents,details,source){
 const target=windowRef;
 if(quitting||!target||target.isDestroyed()||target.webContents!==contents||recoveringContents.has(contents))return;
 recoveringContents.add(contents);
 rendererCrashCount++;
 console.error('OMH renderer exited via '+source+': '+details.reason+' ('+details.exitCode+')');
 setImmediate(()=>{
  if(quitting||target.isDestroyed()||target!==windowRef)return;
  if([RECOVERY_URL,RUNTIME_RECOVERY_URL].includes(contents.getURL())){
   showFailure('OpenUI recovery renderer exited. Restart OpenMind Harness.');
   return;
  }
  try{
   createWindow({recovery:true});
   target.destroy();
  }catch(error){showFailure('OpenUI recovery could not start: '+error.message);}
 });
}
// Electron exposes the same event at the application and WebContents levels.
// Only the current workspace can initiate recovery, and only once per exit.
app.on('render-process-gone',(_event,contents,details)=>recoverRenderer(contents,details,'app'));
function createWindow({recovery=false}={}){
 windowRef=new BrowserWindow({
  width:1320,height:870,minWidth:390,minHeight:390,
  backgroundColor:'#06051a',title:'OpenMind Harness',
  icon:join(__dirname,'icon.png'),
  show:false,autoHideMenuBar:process.platform!=='darwin',
  webPreferences:{
   nodeIntegration:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,
   preload:join(__dirname,'chat-preload.cjs'),
   webSecurity:true,allowRunningInsecureContent:false,
   devTools:process.env.OMH_DESKTOP_DEVTOOLS==='1'
  }
 });
 const target=windowRef;
 const crashedContents=target.webContents;
 target.webContents.on('render-process-gone',(_event,details)=>{
  if(windowRef===target){attachmentVault.clear();shareEpoch++;pythonBroker?.invalidate();}
  recoverRenderer(crashedContents,details,'webContents');
 });
 target.webContents.on('did-fail-load',(_event,code,_description,url,isMainFrame)=>{
  if(isMainFrame&&code!==-3&&dashboardURL&&(url===dashboardURL||url.startsWith(dashboardURL+'/')))showRendererRecovery(target);
 });
 target.once('ready-to-show',()=>{if(!target.isDestroyed())target.show();});
 // CI-only evidence: capture real Chromium-rendered OMH desktop/mobile layouts.
 // No provider tokens or prompts are included in the default offline fixture.
 if(process.env.OMH_DESKTOP_SCREENSHOT_DIR&&!recovery){
  let captured=false;
  windowRef.webContents.on('did-finish-load',async()=>{
   if(captured||!dashboardURL||windowRef.webContents.getURL()!==dashboardURL+'/')return;
   captured=true;
   try{
    const folder=resolve(process.env.OMH_DESKTOP_SCREENSHOT_DIR);
    mkdirSync(folder,{recursive:true});
    // Clear stale acceptance evidence before this launch: a previous run's
    // mcp-acceptance.json must never be mistaken for this launch's result.
    rmSync(join(folder,'mcp-acceptance.json'),{force:true});
    await windowRef.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
     const deadline=Date.now()+5000;
     const timer=setInterval(()=>{
      if(document.querySelector('#root .composer')){clearInterval(timer);resolve(true);}
      else if(Date.now()>=deadline){clearInterval(timer);reject(new Error('OpenUI chat composer did not render'));}
     },50);
    })`);
    for(const [name,width,height] of [['desktop',1440,900],['mobile',420,880]]){
     windowRef.setSize(width,height);
     await new Promise(resolve=>setTimeout(resolve,1000));
     const screenshot=await windowRef.webContents.capturePage();
     await writeFile(join(folder,'omh-chat-'+name+'.png'),screenshot.toPNG());
    }
    // Use actual Electron content dimensions, not a browser-only viewport.
    // Resizing must leave the complete composer, heading and unsent draft usable.
    const layoutAssert=require('node:assert/strict');
    const composerOrb=await windowRef.webContents.executeJavaScript(
     "!!document.querySelector('.native-design .composer .orb-black')");
    layoutAssert.ok(composerOrb,'Native design must include a black chrome composer orb');
    windowRef.setSize(1440,900);
    await windowRef.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
     document.querySelector('button[aria-label=Settings]').click();
     const deadline=Date.now()+5000;
     const timer=setInterval(()=>{
      if(document.querySelector('main.native-settings #native-mcp-title')){clearInterval(timer);resolve(true);}
      else if(Date.now()>=deadline){clearInterval(timer);reject(new Error('Native Settings page did not render'));}
     },50);
    })`);
    await writeFile(join(folder,'omh-settings-desktop.png'),(await windowRef.webContents.capturePage()).toPNG());
    await windowRef.webContents.executeJavaScript("document.querySelector('.native-settings button[aria-label=Close]').click()");
    await windowRef.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
     const deadline=Date.now()+5000;
     const timer=setInterval(()=>{
      if(document.querySelector('.composer textarea')){clearInterval(timer);resolve(true);}
      else if(Date.now()>=deadline){clearInterval(timer);reject(new Error('Native chat did not return from Settings'));}
     },50);
    })`);
    // Exercise Chromium's real permission query and request paths in the workspace.
    const permissionEvidence=await windowRef.webContents.executeJavaScript(`(async()=>{
     const before=await navigator.permissions.query({name:'geolocation'});
     const request=await new Promise(resolve=>navigator.geolocation.getCurrentPosition(
      ()=>resolve('granted'),error=>resolve(error.code===1?'denied':'error:'+error.code),{timeout:5000}));
     const after=await navigator.permissions.query({name:'geolocation'});
     return {before:before.state,request,after:after.state};
    })()`);
    layoutAssert.deepEqual(permissionEvidence,{before:'denied',request:'denied',after:'denied'},'Workspace permissions must fail closed');
    console.log('OMH CI real Chromium permission query and request denial passed');
    const checkpointEvidence=await windowRef.webContents.executeJavaScript(`(()=>{
     const api=window.omhDesktopChat;
     const before=JSON.stringify(api.read());
     const invalid=[null,[],{providerId:'',draft:'x',history:[],extra:true},
      {providerId:'',draft:'x'.repeat(8001),history:[]},
      {providerId:'',draft:'',history:[{role:'system',content:'invalid'}]}];
     const rejected=invalid.map(value=>api.write(value,api.privacy().revision)===false);
     return {rejected,unchanged:JSON.stringify(api.read())===before};
    })()`);
    layoutAssert.deepEqual(checkpointEvidence,{rejected:[true,true,true,true,true],unchanged:true},'Invalid checkpoint IPC writes must preserve existing state');
    console.log('OMH CI real checkpoint IPC invalid payload rejection passed');
    const attachmentControl=await windowRef.webContents.executeJavaScript(`({
     present:[...document.querySelectorAll('.composer .attach-trigger')].some(button=>button.textContent.trim()==='Attach files'),
     methods:Object.keys(window.omhDesktopAttachments).sort()
    })`);
    layoutAssert.deepEqual(attachmentControl,{present:true,methods:['approveSend','clear','listSaved','pick','previewSaved','remove','removeSaved','save','searchSaved']},'Native composer must expose only the scoped attachment controls');
    const nativeCsv=await extractInWorker('csv',Buffer.from('name,value\n"sample, item",42\n'));
    layoutAssert.equal(nativeCsv,'"name"\t"value"\n"sample, item"\t"42"','Bundled document worker must extract CSV from the real desktop process');
    const testLibrary=join(folder,'.file-library-verification.v1');
    const testLibraryId=randomUUID();
    try{
     const entry={id:testLibraryId,name:'library-check.csv',type:'csv',size:28,sha256:'ab'.repeat(32),text:nativeCsv};
     layoutAssert.equal(documentLibrary(testLibrary).save(entry).id,testLibraryId);
     const encryptedFile=await readFile(testLibrary);
     layoutAssert.equal(encryptedFile.includes(Buffer.from(entry.name)),false);
     layoutAssert.equal(encryptedFile.includes(Buffer.from('sample, item')),false);
     layoutAssert.equal(documentLibrary(testLibrary).preview(testLibraryId)?.text,nativeCsv);
     layoutAssert.equal(documentLibrary(testLibrary).remove(testLibraryId),true);
     layoutAssert.deepEqual(documentLibrary(testLibrary).list(),[]);
    }finally{rmSync(testLibrary,{force:true});}
    console.log('OMH CI native document worker and OS-encrypted library reload passed');
    // A different WebContents at the exact trusted URL must not gain checkpoint IPC access.
    const checkpointBefore=JSON.stringify(chatCheckpoint);
    const foreignWindow=new BrowserWindow({show:false,webPreferences:{
     nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,
     preload:join(__dirname,'chat-preload.cjs')
    }});
    try{
     await foreignWindow.loadURL(dashboardURL+'/');
     layoutAssert.equal(foreignWindow.webContents.getURL(),dashboardURL+'/');
     const foreignEvidence=await foreignWindow.webContents.executeJavaScript(`(()=>{
      const api=window.omhDesktopChat;
      return {read:api.read(),privacy:api.privacy(),change:api.changePrivacy('delete-all',null,0),write:api.write({providerId:'',draft:'unauthorized foreign window',history:[]},0)};
     })()`);
     layoutAssert.deepEqual(foreignEvidence,{read:null,privacy:null,change:null,write:false});
     const foreignAttachment=await foreignWindow.webContents.executeJavaScript('Promise.all([window.omhDesktopAttachments.pick(),window.omhDesktopAttachments.remove("missing"),window.omhDesktopAttachments.clear(),window.omhDesktopAttachments.listSaved(),window.omhDesktopAttachments.previewSaved("missing"),window.omhDesktopAttachments.removeSaved("missing"),window.omhDesktopAttachments.save("missing"),window.omhDesktopAttachments.approveSend({}),window.omhDesktopAttachments.searchSaved("private")])');
     layoutAssert.deepEqual(foreignAttachment,[{status:'denied'},false,false,{status:'denied'},{status:'denied'},{status:'denied'},{status:'denied'},{status:'denied'},{status:'denied'}],'Foreign WebContents must not access attachment IPC');
     layoutAssert.equal(JSON.stringify(chatCheckpoint),checkpointBefore,'Foreign window must not change checkpoint');
    }finally{if(!foreignWindow.isDestroyed())foreignWindow.destroy();}
    console.log('OMH CI real foreign WebContents checkpoint IPC denial passed');
    // Inspect the real child-frame global, not the parent realm or a mocked IPC event.
    const subframeCheckpointBefore=JSON.stringify(chatCheckpoint);
    const subframeName='omh-ci-checkpoint-subframe';
    await windowRef.webContents.executeJavaScript(`(()=>{
     const frame=document.createElement('iframe');
     frame.name='omh-ci-checkpoint-subframe';
     frame.id=frame.name;
     frame.hidden=true;
     document.body.appendChild(frame);
    })()`);
    try{
     const parent=windowRef.webContents.mainFrame;
     const deadline=Date.now()+5000;
     let child;
     while(!(child=parent.frames.find(frame=>frame.name===subframeName))&&Date.now()<deadline){
      await new Promise(resolve=>setTimeout(resolve,50));
     }
     layoutAssert.ok(child,'Real Electron child frame must exist');
     layoutAssert.ok(child.parent,'Child must not be the main frame');
     const childEvidence=await child.executeJavaScript(`({
      isChild:window!==window.top,
      checkpointApi:typeof window.omhDesktopChat,
      nodeRequire:typeof window.require,
      nodeProcess:typeof window.process
     })`);
     layoutAssert.deepEqual(childEvidence,{isChild:true,checkpointApi:'undefined',nodeRequire:'undefined',nodeProcess:'undefined'},'Subframes must not receive the checkpoint preload or Node APIs');
     layoutAssert.equal(JSON.stringify(chatCheckpoint),subframeCheckpointBefore);
    }finally{
     await windowRef.webContents.executeJavaScript("document.getElementById('omh-ci-checkpoint-subframe')?.remove()");
    }
    console.log('OMH CI real child frame checkpoint bridge isolation passed');
    const readLayout=()=>windowRef.webContents.executeJavaScript(`(()=>{
     const visible=(selector,clipSelector)=>{
      const el=document.querySelector(selector);
      if(!el)return false;
      const r=el.getBoundingClientRect();
      const clip=clipSelector?document.querySelector(clipSelector)?.getBoundingClientRect():null;
      const style=getComputedStyle(el);
      return style.visibility==='visible'&&style.display!=='none'&&r.width>0&&r.height>0&&
       r.left>=-1&&r.top>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&
       (!clipSelector||!!clip&&r.top>=clip.top-1&&r.bottom<=clip.bottom+1);
     };
     return {width:innerWidth,height:innerHeight,heading:visible('.empty-state h2','.conversation'),
      composer:visible('.composer'),textarea:visible('#message'),
      send:visible('.compose-row button[type=submit]'),attach:visible('.compose-row .attach-trigger'),draft:document.querySelector('#message')?.value};
    })()`);
    const setLayoutDraft=value=>windowRef.webContents.executeJavaScript(
     '(()=>{const field=document.querySelector("#message");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(field,'+
     JSON.stringify(value)+');field.dispatchEvent(new Event("input",{bubbles:true}));})()');
    // Verify the restored fixture before exercising the empty-state layout.
    // This runs only in the explicit screenshot acceptance harness.
    const restored=chatCheckpoint;
    if(restored?.history.length){
     const assert=require('node:assert/strict');
     assert.equal(restored.draft,'Unsaved checkpoint draft');
     assert.deepEqual(restored.history,[{role:'user',content:'Checkpoint fixture question'},{role:'assistant',content:'Checkpoint fixture answer'}]);
     assert.equal(await windowRef.webContents.executeJavaScript(`document.querySelector('#message')?.value === 'Unsaved checkpoint draft' && document.querySelector('.message.user')?.textContent.includes('Checkpoint fixture question') && document.querySelector('.message.assistant')?.textContent.includes('Checkpoint fixture answer')`),true,'Restart must render the persisted fixture');
     await writeFile(join(folder,'checkpoint-restart.json'),JSON.stringify({historyRestored:true,draftRestored:true}));
     // Reset only the in-memory fixture for the empty-state layout test.
     chatCheckpoint={providerId:restored.providerId,draft:'',history:[]};
     await windowRef.loadURL(dashboardURL+'/');
     await windowRef.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const deadline=Date.now()+5000;const timer=setInterval(()=>{if(document.querySelector('.empty-state h2')&&document.querySelector('#message')){clearInterval(timer);resolve(true);}else if(Date.now()>=deadline){clearInterval(timer);reject(new Error('Empty layout fixture did not render'));}},50);})`);
    }
    const originalDraft=(await readLayout()).draft;
    layoutAssert.equal(typeof originalDraft,'string');
    const layoutDraft='Unsent layout verification draft';
    await setLayoutDraft(layoutDraft);
    const layouts=[];
    for(const [name,width,height] of [['portrait',420,880],['landscape',844,390],['short-wide',1440,550],['portrait-return',420,880]]){
     windowRef.setContentSize(width,height);
     let state;
     const deadline=Date.now()+6000;
     do{
      await new Promise(resolve=>setTimeout(resolve,100));
      state=await readLayout();
      if(state.width===width&&state.height===height&&state.heading&&state.composer&&state.textarea&&state.send&&state.attach&&state.draft===layoutDraft)break;
     }while(Date.now()<deadline);
     layoutAssert.deepEqual(state,{width,height,heading:true,composer:true,textarea:true,send:true,attach:true,draft:layoutDraft},'Installed OpenUI layout: '+name);
     const frame=await windowRef.webContents.capturePage();
     await writeFile(join(folder,'omh-layout-'+name+'.png'),frame.toPNG());
     layouts.push({name,width,height,heading:true,composer:true,textarea:true,send:true,attach:true,draftPreserved:true});
     console.log('OMH CI layout '+name+' '+width+'x'+height+' passed');
    }
    await setLayoutDraft(originalDraft);
    const readMotion=()=>windowRef.webContents.executeJavaScript(`(()=>{
     const stage=document.querySelector('.stage');
     const cyan=getComputedStyle(stage,'::before'),violet=getComputedStyle(stage,'::after');
     return {reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
      cyanName:cyan.animationName,violetName:violet.animationName,cyan:cyan.transform,violet:violet.transform};
    })()`);
    const motionBefore=await readMotion();
    await new Promise(resolve=>setTimeout(resolve,400));
    const motionAfter=await readMotion();
    if(motionBefore.reduced){
     layoutAssert.equal(motionBefore.cyanName,'none');
     layoutAssert.equal(motionBefore.violetName,'none');
    }else{
     layoutAssert.equal(motionBefore.cyanName,'omh-current-cyan');
     layoutAssert.equal(motionBefore.violetName,'omh-current-violet');
     layoutAssert.notEqual(motionBefore.cyan,motionAfter.cyan,'Cyan current must animate');
     layoutAssert.notEqual(motionBefore.violet,motionAfter.violet,'Violet current must animate');
    }
    await writeFile(join(folder,'openui-layout.json'),JSON.stringify({layouts,motion:motionBefore.reduced?'reduced-motion-respected':'both-currents-animated'}));
    console.log('OMH CI layout and motion acceptance passed');
    if(process.env.OMH_DESKTOP_MCP_ACCEPTANCE==='1'){
     const assert=require('node:assert/strict');
     const status=async()=>await fetch(dashboardURL+'/api/plugins/omjb').then(r=>{assert.equal(r.status,200);return r.json();});
     const before=await status();
     assert.equal(before.connected,true);
     assert.equal(before.state,'connected');
     assert.equal(before.bridgeRevision,'39b0f9a8d9872077524c5c99e5721aba1deff367','Installed desktop must use the pinned standalone MCP SDK client');
     assert.deepEqual([...before.tools].sort(),['omjb_compare_runs','omjb_list_runs','omjb_pending_reviews','omjb_run_summary','omjb_status']);
     assert.ok(Number.isInteger(before.pid)&&before.pid>0);
     assert.equal((await fetch(dashboardURL+'/classic')).status,404);
     const session=await fetch(dashboardURL+'/api/session').then(r=>r.json());
     // Real installed runtime: prove denied requests cannot restart the
     // connected evidence process, even with an otherwise valid admin token.
     const admin=process.env.OMH_DASHBOARD_ADMIN_TOKEN;
     assert.ok(typeof admin==='string'&&admin.length>=32,'Missing CI administrator token');
     const requestAction=(name,headers)=>fetch(dashboardURL+'/api/plugins/omjb/'+name,{
      method:'POST',headers,body:'{}'
     });
     const validHeaders={'Origin':dashboardURL,'Content-Type':'application/json','X-OMH-CSRF':session.csrf,'X-OMH-Admin-Token':admin};
     const noOrigin={...validHeaders};delete noOrigin.Origin;
     const noCsrf={...validHeaders};delete noCsrf['X-OMH-CSRF'];
     const denied=[
      ['missing-origin',noOrigin],
      ['foreign-origin',{...validHeaders,Origin:'https://example.invalid'}],
      ['missing-csrf',noCsrf],
      ['invalid-csrf',{...validHeaders,'X-OMH-CSRF':'invalid'}],
      ['cross-site',{...validHeaders,'Sec-Fetch-Site':'cross-site'}],
      ['non-json',{...validHeaders,'Content-Type':'text/plain'}]
     ];
     for(const [label,headers] of denied){
      assert.equal((await requestAction('retry',headers)).status,403,'MCP retry: '+label);
      const unchanged=await status();
      assert.ok(unchanged.connected&&unchanged.pid===before.pid,'Denied request changed MCP process: '+label);
     }
     // Do not include credential values or response bodies in assertions/logs.
     for(const path of ['/api/session','/api/state','/api/plugins/omjb','/api/chat','/api/connectors']){
      const response=await fetch(dashboardURL+path);
      assert.equal(response.status,200,'Expected read-only endpoint: '+path);
      const body=await response.text();
      assert.ok(!body.includes(admin),'Administrator credential exposed by '+path);
     }

     const retry=await fetch(dashboardURL+'/api/plugins/omjb/retry',{method:'POST',headers:{'Origin':dashboardURL,'Content-Type':'application/json','X-OMH-CSRF':session.csrf},body:'{}'});
     assert.equal(retry.status,200);
     const after=await status();
     assert.equal(after.connected,true);
     assert.notEqual(after.pid,before.pid);
     assert.throws(()=>process.kill(before.pid,0),{code:'ESRCH'});
     const action=async(name,admin)=>await fetch(dashboardURL+'/api/plugins/omjb/'+name,{method:'POST',headers:{'Origin':dashboardURL,'Content-Type':'application/json','X-OMH-CSRF':session.csrf,...(admin?{'X-OMH-Admin-Token':admin}:{})},body:'{}'});
     assert.equal((await action('disable')).status,200);
     assert.equal((await status()).connected,false);
     assert.equal((await action('enable')).status,403);
     assert.equal((await status()).connected,false);
     // Use a distinct random credential, not the audit chain's zero genesis hash.
     let wrongAdmin;
     do { wrongAdmin=require('node:crypto').randomBytes(32).toString('hex'); }
     while(wrongAdmin===admin||wrongAdmin==='0'.repeat(64));
     assert.equal((await action('enable',wrongAdmin)).status,403,'Invalid administrator token must be rejected');
     assert.equal((await status()).connected,false,'Invalid administrator token must not enable MCP');
     console.log('OMH CI MCP authorization matrix and administrator credential non-disclosure passed');

     assert.equal((await action('enable',process.env.OMH_DASHBOARD_ADMIN_TOKEN)).status,200);
     const enabled=await status();
     assert.equal(enabled.connected,true);
     assert.notEqual(enabled.pid,after.pid);
     assert.throws(()=>process.kill(after.pid,0),{code:'ESRCH'});
     // Exercise the actual installed OpenUI rather than calling the API
     // directly: Electron does not implement browser-native window.prompt().
     windowRef.setContentSize(1100,760);
     const uiEval=code=>windowRef.webContents.executeJavaScript(code);
     const waitUI=async(code,label)=>{
      const deadline=Date.now()+12000;
      while(Date.now()<deadline){
       if(await uiEval(code))return;
       await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error('Installed OpenUI action: '+label);
     };
     const clickUI=(selector,label)=>uiEval(
      '(()=>{const button=[...document.querySelectorAll('+JSON.stringify(selector)+')].find(b=>!b.disabled&&b.textContent.trim().endsWith('+JSON.stringify(label)+'));if(!button)return false;button.click();return true;})()');
     const buttonAvailable=label=>'[...document.querySelectorAll(".evidence-card button")].some(b=>!b.disabled&&b.textContent.trim()==='+JSON.stringify(label)+')';
     const fillToken=async value=>{
      try{
       assert.equal(await uiEval('(()=>{const field=document.querySelector("#runtime-admin-token");if(!field||field.type!=="password")return false;field.value='+JSON.stringify(value)+';return true;})()'),true);
      }catch{throw Error('Installed administrator input unavailable');}
     };
     const openEnable=async()=>{
      await waitUI(buttonAvailable('Enable'),'Enable unavailable');
      assert.equal(await clickUI('.evidence-card button','Enable'),true);
      await waitUI('!!document.querySelector("dialog[open] #runtime-admin-token")','Administrator dialog missing');
      assert.equal(await uiEval('document.querySelector("#runtime-admin-token").value === ""'),true,'Credential input must start empty');
     };
     assert.equal(await clickUI('nav button','Plugins'),true);
     await waitUI(buttonAvailable('Disable'),'Disable unavailable');
     assert.equal(await clickUI('.evidence-card button','Disable'),true);
     await waitUI('!!document.querySelector("dialog[open]")','Disable confirmation missing');
     assert.equal(await clickUI('dialog[open] button','Confirm action'),true);
     await waitUI(buttonAvailable('Enable'),'Disable did not update UI');
     assert.equal((await status()).connected,false);
     await openEnable();
     await fillToken(wrongAdmin);
     assert.equal(await clickUI('dialog[open] button','Cancel'),true);
     assert.equal((await status()).connected,false,'Cancelled dialog must not enable MCP');
     await openEnable();
     await fillToken(wrongAdmin);
     assert.equal(await clickUI('dialog[open] button','Confirm action'),true);
     await waitUI('!!document.querySelector(".runtime-page [role=alert]")&&document.querySelector(".runtime-page [role=alert]").textContent.includes("Administrator authorization required")','Incorrect token rejection missing');
     assert.equal((await status()).connected,false);
     await openEnable();
     await fillToken(admin);
     assert.equal(await clickUI('dialog[open] button','Confirm action'),true);
     await waitUI(buttonAvailable('Disable'),'Valid administrator token did not enable MCP');
     const uiEnabled=await status();
     assert.equal(uiEnabled.connected,true);
     assert.notEqual(uiEnabled.pid,enabled.pid);
     assert.equal(await uiEval('!document.querySelector("#runtime-admin-token")'),true);
     assert.equal(await clickUI('nav button','Chat'),true);
     await waitUI('!!document.querySelector("#root .composer")','Chat unavailable after privileged action');
     console.log('OMH CI installed OpenUI administrator action acceptance passed');
     // Real installed tool calls use the same supervised MCP process and
     // actual SQLite fixture. No mocked result or model execution.
     const callEvidence=(tool,args,headers=validHeaders)=>fetch(dashboardURL+'/api/plugins/omjb/call',{
      method:'POST',headers,body:JSON.stringify({tool,arguments:args})
     });
     const wrongHeaders={...validHeaders,'X-OMH-Admin-Token':wrongAdmin};
     assert.equal((await callEvidence('omjb_status',{},wrongHeaders)).status,403);
     assert.equal((await callEvidence('omjb_status',{},noOrigin)).status,403);
     assert.equal((await callEvidence('omjb_status',{},noCsrf)).status,403);
     const {evidenceConfigPath}=await import(pathToFileURL(join(runtimeFolder(),'modules','omjb-lifecycle.mjs')).href);
     const auditPath=join(require('node:path').dirname(evidenceConfigPath()),'omh-evidence-audit','calls.jsonl');
     const {verifyJournal}=await import(pathToFileURL(join(runtimeFolder(),'modules','bridge-audit','audit-journal.mjs')).href);
     const prior=await readFile(auditPath,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
     const priorCount=verifyJournal(prior).count;
     assert.equal((await callEvidence('omjb_status',{unexpected:1})).status,400);
     const calls=[
      ['omjb_status',{},r=>r.configured===true&&r.read_only===true&&r.runs===2],
      ['omjb_list_runs',{limit:2},r=>Array.isArray(r.runs)&&r.runs.length===2],
      ['omjb_run_summary',{run_id:1},r=>r.found===true&&r.run_id===1],
      ['omjb_pending_reviews',{run_id:1},r=>r.found===true&&r.run_id===1],
      ['omjb_compare_runs',{baseline_id:1,candidate_id:2},r=>r.found===true]
     ];
     for(const [tool,args,check] of calls){
      const response=await callEvidence(tool,args);
      assert.equal(response.status,200,'Installed evidence call: '+tool);
      assert.ok(check(await response.json()),'Unexpected installed evidence result: '+tool);
     }
     const rawAudit=await readFile(auditPath,'utf8');
     const auditState=verifyJournal(rawAudit);
     const newEvents=rawAudit.trimEnd().split('\n').slice(priorCount).map(line=>JSON.parse(line).event);
     assert.deepEqual(newEvents.map(e=>e.phase),['attempted','denied',...calls.flatMap(()=>['attempted','permitted','completed'])]);
     assert.equal(auditState.count-priorCount,17);
     assert.ok(newEvents.every(e=>/^[a-f0-9]{64}$/.test(e.args_digest)));
     assert.ok(!rawAudit.includes(admin),'Audit contains valid administrator token');
     assert.ok(!rawAudit.includes(wrongAdmin),'Audit contains rejected administrator token');
     assert.ok(!rawAudit.includes('unexpected'),'Audit contains unexpected argument marker');
     assert.equal((await status()).pid,uiEnabled.pid,'Evidence calls must not create a second server');
     console.log('OMH CI installed audited MCP tool acceptance passed (five real read-only tools)');
     // Exercise cancellation across the real packaged dashboard and the
     // pinned SDK transport while the SQLite subprocess cannot return.
     const python=process.env.OMJB_PYTHON;
     const db=process.env.OMJB_DB_PATH;
     assert.ok(python&&db,'Installed cancellation fixture is required');
     const locker=spawn(python,['-u','-c',
      'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("BEGIN EXCLUSIVE"); print("locked",flush=True); sys.stdin.readline(); c.rollback(); c.close()',db],
      {stdio:['pipe','pipe','pipe'],windowsHide:true});
     const lockerExit=new Promise(resolve=>{locker.once('close',resolve);locker.once('error',()=>resolve(-1));});
     const waitForAudit=async(count)=>{
      const deadline=Date.now()+4000;
      do{
       const raw=await readFile(auditPath,'utf8');
       if(raw.endsWith('\n')&&verifyJournal(raw).count>=count)return raw;
       await new Promise(resolve=>setTimeout(resolve,20));
      }while(Date.now()<deadline);
      throw Error('Installed SDK cancellation audit did not advance');
     };
     try{
      let lockOutput='';
      locker.stdout.on('data',chunk=>{lockOutput+=chunk;});
      const lockDeadline=Date.now()+4000;
      while(lockOutput.trim()!=='locked'&&Date.now()<lockDeadline&&locker.exitCode===null)
       await new Promise(resolve=>setTimeout(resolve,20));
      assert.equal(lockOutput.trim(),'locked','Unable to acquire SQLite test lock');
      const controller=new AbortController();
      const result=fetch(dashboardURL+'/api/plugins/omjb/call',{
       method:'POST',headers:validHeaders,signal:controller.signal,body:JSON.stringify({tool:'omjb_status',arguments:{}})
      }).then(async r=>{await r.arrayBuffer();return r.status;},e=>e.name);
      try{await waitForAudit(auditState.count+2);}finally{controller.abort();}
      assert.equal(await result,'AbortError');
      const afterCancel=await waitForAudit(auditState.count+3);
      assert.deepEqual(afterCancel.trimEnd().split('\n').slice(auditState.count).map(l=>JSON.parse(l).event.phase),['attempted','permitted','cancelled']);
      assert.equal((await status()).pid,uiEnabled.pid,'In-flight cancellation must not restart the MCP server');
      locker.stdin.end('\n');
      assert.equal(await lockerExit,0);
     }finally{if(locker.exitCode===null&&locker.signalCode===null)locker.kill();await lockerExit;}
     const recoveredCall=await callEvidence('omjb_status',{});
     assert.equal(recoveredCall.status,200);
     assert.ok(calls[0][2](await recoveredCall.json()));
     assert.equal(verifyJournal(await readFile(auditPath,'utf8')).count,auditState.count+6);
     assert.equal((await status()).pid,uiEnabled.pid);
     console.log('OMH CI installed pinned SDK cancelled an in-flight real MCP call without reconnecting');


     // Reached only after both process.kill(pid,0) ESRCH assertions above,
     // so both superseded MCP processes are proven terminated, not merely
     // replaced. commitSha/packageSha256 associate this evidence with the
     // exact candidate and installer; they are null when the launcher did
     // not supply them (Electron-from-source runs have no package hash).
     await writeFile(join(folder,'mcp-acceptance.json'),JSON.stringify({
      connected:true,bridgeRevision:before.bridgeRevision,installedCallCancellation:true,
      tools:[...after.tools].sort(),
      initialPid:before.pid,reconnectedPid:after.pid,enabledPid:enabled.pid,
      pidsPositiveDistinct:Number.isInteger(before.pid)&&before.pid>0&&Number.isInteger(after.pid)&&after.pid>0&&Number.isInteger(enabled.pid)&&enabled.pid>0&&before.pid!==after.pid&&after.pid!==enabled.pid&&before.pid!==enabled.pid,
      oldPidsTerminated:true,
      unauthorizedEnable:403,legacyRoute:404,
      deniedRetryCases:denied.map(([name])=>name),invalidAdminDenied:true,adminCredentialNotExposed:true,
      installedAdminDialog:true,uiEnabledPid:uiEnabled.pid,
      auditedEvidenceCalls:5,auditEventsAdded:17,invalidArgumentsDenied:true,unauthorizedCallsDenied:true,
      commitSha:process.env.GITHUB_SHA||process.env.OMH_DESKTOP_ACCEPTANCE_COMMIT_SHA||null,
      packageSha256:process.env.OMH_DESKTOP_PACKAGE_SHA256||null
     }));
    }
    // Installed-app regression: actually terminate Chromium, require the
    // recovery-only page, invoke the same native menu action as the operator,
    // and require the real OpenUI workspace to render again.
    const assert=require('node:assert/strict');
    const waitFor=async(check,label)=>{
     const deadline=Date.now()+12000;
     while(Date.now()<deadline){
      try{if(await check())return;}catch{}
      await new Promise(resolve=>setTimeout(resolve,100));
     }
     throw Error(label);
    };
    const beforeURL=dashboardURL;
    const beforeRuntime=runtime.pid;
    // Make an explicit saving choice via the same Settings UI as users.
    if(!savingChats){
     await windowRef.webContents.executeJavaScript("document.querySelector('button[aria-label=Settings]').click()");
     await waitFor(()=>windowRef.webContents.executeJavaScript("!!document.querySelector('[data-chat-privacy=enable]')"),"Chat saving control missing");
     await windowRef.webContents.executeJavaScript("document.querySelector('[data-chat-privacy=enable]').click()");
     await waitFor(()=>windowRef.webContents.executeJavaScript("!!document.querySelector('[data-chat-privacy=confirm]')"),"Chat saving confirmation missing");
     await windowRef.webContents.executeJavaScript("document.querySelector('[data-chat-privacy=confirm]').click()");
     await waitFor(()=>windowRef.webContents.executeJavaScript("window.omhDesktopChat.privacy().enabled === true"),"Consent did not enable saving");
     await windowRef.webContents.executeJavaScript("document.querySelector('button[aria-label=Close]').click()");
    }
    // Synthetic transcript is checkpoint test data, not a simulated MCP
    // result or provider invocation. Exercise real React rendering and input.
    const fixture={providerId:'',draft:'',history:[
     {role:'user',content:'Checkpoint fixture question'},
     {role:'assistant',content:'Checkpoint fixture answer'}
    ]};
    assert.equal(await windowRef.webContents.executeJavaScript(
     'window.omhDesktopChat.write('+JSON.stringify(fixture)+', window.omhDesktopChat.privacy().revision)'),true,'Valid top-level checkpoint must be accepted');
    assert.equal(await windowRef.webContents.executeJavaScript(
     'window.omhDesktopChat.write({...'+JSON.stringify(fixture)+',token:"not-a-real-secret"})'),false);
    await windowRef.loadURL(beforeURL);
    await waitFor(()=>windowRef.webContents.executeJavaScript(
     "document.querySelector('.message.user')?.textContent.includes('Checkpoint fixture question') && document.querySelector('.message.assistant')?.textContent.includes('Checkpoint fixture answer')"),
     'Stored transcript did not render');
    await windowRef.webContents.executeJavaScript(`(()=>{
     const field=document.querySelector('#message');
     Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'Unsaved checkpoint draft');
     field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await waitFor(()=>windowRef.webContents.executeJavaScript(
     "window.omhDesktopChat.read()?.draft === 'Unsaved checkpoint draft'"),'React draft checkpoint missing');
    const crashedWindow=windowRef;
    const beforeCrashCount=rendererCrashCount;
    const rendererPid=crashedWindow.webContents.getOSProcessId();
    assert.ok(Number.isInteger(rendererPid)&&rendererPid>0&&rendererPid!==process.pid&&rendererPid!==beforeRuntime);
    assert.ok(app.getAppMetrics().some(metric=>metric.pid===rendererPid&&metric.type==='Tab'),'Target must be an Electron renderer');
    console.log('OMH CI terminating workspace renderer PID '+rendererPid);
    // Linux packaged Chromium's deliberate-crash path may stall in crash
    // handling. Send SIGKILL directly to this verified renderer in CI only.
    // Windows retains Electron's already-proven crash injection.
    if(process.platform==='linux')process.kill(rendererPid,'SIGKILL');
    else crashedWindow.webContents.forcefullyCrashRenderer();
    await waitFor(()=>rendererCrashCount===beforeCrashCount+1&&windowRef!==crashedWindow&&crashedWindow.isDestroyed()&&windowRef.webContents.getURL()===RECOVERY_URL&&
     windowRef.webContents.executeJavaScript("document.querySelector('h1')?.textContent === 'OpenUI unavailable' && !document.querySelector('.composer')"),
     'Renderer crash did not display OpenUI recovery');
    assert.notEqual(windowRef.webContents.getOSProcessId(),rendererPid,'Recovery must use a fresh renderer');
    assert.equal(await windowRef.webContents.executeJavaScript('window.omhDesktopChat.read()'),null);
    assert.equal(await windowRef.webContents.executeJavaScript('window.omhDesktopChat.write('+JSON.stringify({providerId:'',draft:'unauthorized',history:[]})+')'),false);
    const recoveryFrame=await windowRef.webContents.capturePage();
    await writeFile(join(folder,'omh-openui-recovery.png'),recoveryFrame.toPNG());
    const retryMenu=Menu.getApplicationMenu().getMenuItemById('retry-openui');
    assert.ok(retryMenu);
    retryMenu.click(retryMenu,windowRef);
    await waitFor(()=>windowRef.webContents.getURL()===beforeURL+'/'&&
     windowRef.webContents.executeJavaScript("!!document.querySelector('#root .composer')"),
     'Retry did not restore OpenUI');
    await waitFor(()=>windowRef.webContents.executeJavaScript(
     "document.querySelector('#message')?.value === 'Unsaved checkpoint draft' && document.querySelector('.message.user')?.textContent.includes('Checkpoint fixture question') && document.querySelector('.message.assistant')?.textContent.includes('Checkpoint fixture answer')"),
     'Recovered chat or draft missing');
    assert.equal(runtime.pid,beforeRuntime,'Recovery must not restart runtime');
    assert.equal((await fetch(beforeURL+'/classic')).status,404);
    await writeFile(join(folder,'openui-recovery.json'),JSON.stringify({rendererCrash:true,replacedWindow:true,rendererReplaced:true,recoveryPage:true,retry:true,sameRuntime:true,chatRestored:true,draftRestored:true,recoveryAccessDenied:true,legacyRoute:404}));
    // Launch a real second desktop process against the same Electron profile.
    // It must exit before starting a runtime or touching the saved checkpoint.
    const firstRuntime=runtime;
    const firstWindow=windowRef;
    const firstCheckpoint=JSON.stringify(chatCheckpoint);
    const firstSecondInstanceCount=secondInstanceCount;
    const duplicateEnv={...process.env};
    delete duplicateEnv.ELECTRON_RUN_AS_NODE;
    delete duplicateEnv.OMH_DESKTOP_SCREENSHOT_DIR;
    delete duplicateEnv.OMH_DESKTOP_MCP_ACCEPTANCE;
    const duplicate=spawn(process.execPath,[
     ...(!app.isPackaged?[app.getAppPath()]:[]),
     '--user-data-dir='+app.getPath('userData'),'--disable-gpu'
    ],{env:duplicateEnv,windowsHide:true,stdio:'ignore'});
    try{
     const code=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Duplicate desktop process did not exit')),12000);
      duplicate.once('error',error=>{clearTimeout(timer);reject(error);});
      duplicate.once('exit',(code,signal)=>{clearTimeout(timer);resolve(signal?null:code);});
     });
     assert.equal(code,0,'Duplicate desktop process must exit normally');
     await waitFor(()=>secondInstanceCount===firstSecondInstanceCount+1,'Primary process did not receive duplicate launch');
     assert.equal(runtime,firstRuntime,'Duplicate launch must not replace the runtime');
     assert.equal(windowRef,firstWindow,'Duplicate launch must not replace the workspace');
     assert.equal(dashboardURL,beforeURL);
     assert.equal(JSON.stringify(chatCheckpoint),firstCheckpoint,'Duplicate launch must not modify checkpoint');
     await writeFile(join(folder,'single-instance.json'),JSON.stringify({duplicateExited:true,primaryNotified:true,sameRuntime:true,sameWindow:true,checkpointPreserved:true}));
     console.log('OMH CI real duplicate desktop launch rejected; primary runtime and checkpoint preserved');
    }finally{
     if(duplicate.exitCode===null&&duplicate.signalCode===null)duplicate.kill();
    }
    // Source Electron acceptance: terminate the real bundled runtime, not a
    // mock. Installed MCP acceptance above retains its existing assertions
    // and shutdown path. Never restart a failed runtime implicitly.
    if(!process.env.OMH_DESKTOP_MCP_ACCEPTANCE){
     const oldChild=runtime;
     const saved=JSON.stringify(chatCheckpoint);
     assert.ok(oldChild&&oldChild.pid>0);
     assert.equal(oldChild.kill(),true,'Runtime termination request failed');
     await waitFor(()=>runtime===null&&dashboardURL===undefined&&windowRef.webContents.getURL()===RUNTIME_RECOVERY_URL&&
      windowRef.webContents.executeJavaScript("document.querySelector('h1')?.textContent === 'Local runtime unavailable'"),
      'Runtime exit must revoke workspace trust and show recovery');
     assert.equal(await windowRef.webContents.executeJavaScript('window.omhDesktopChat.read()'),null);
     assert.equal(await windowRef.webContents.executeJavaScript('window.omhDesktopChat.write('+JSON.stringify({providerId:'',draft:'unauthorized',history:[]})+')'),false);
     retryMenu.click(retryMenu,windowRef);
     assert.equal(runtime,null);
     assert.equal(dashboardURL,undefined);
     assert.equal(windowRef.webContents.getURL(),RUNTIME_RECOVERY_URL);
     assert.equal(JSON.stringify(chatCheckpoint),saved,'Runtime exit must preserve checkpoint');
     await writeFile(join(folder,'runtime-exit-recovery.json'),JSON.stringify({runtimeExited:true,workspaceTrustRevoked:true,checkpointPreserved:true,recoveryAccessDenied:true,noImplicitRestart:true}));
     console.log('OMH CI real runtime exit revoked workspace trust and preserved checkpoint');
    }else{
     const stoppingChild=runtime;
     const evidenceStatus=await fetch(dashboardURL+'/api/plugins/omjb').then(r=>r.json());
     assert.ok(evidenceStatus.connected&&Number.isInteger(evidenceStatus.pid)&&evidenceStatus.pid>0);
     assert.equal(await shutdownRuntime(),true,'Bundled runtime must acknowledge graceful IPC shutdown and exit cleanly');
     assert.equal(stoppingChild.exitCode,0);
     assert.equal(runtime,null);
     assert.equal(dashboardURL,undefined);
     await waitFor(()=>{try{process.kill(evidenceStatus.pid,0);return false;}catch(error){return error.code==='ESRCH';}},'Evidence MCP child survived graceful shutdown');
     await writeFile(join(folder,'runtime-shutdown.json'),JSON.stringify({gracefulIpcShutdown:true,runtimeExited:true,evidenceChildExited:true,workspaceTrustRevoked:true}));
     console.log('OMH CI graceful IPC shutdown terminated runtime and real evidence MCP child');
    }
    console.log('Saved OMH desktop screenshot evidence to '+folder);
    app.quit();
   }catch(error){console.error('OMH screenshot capture failed:',error);app.exit(1);}
  });
 }
 target.webContents.on('did-start-navigation',details=>{
  if(windowRef===target&&details.isMainFrame&&!details.isSameDocument){attachmentVault.clear();shareEpoch++;pythonBroker?.invalidate();}
 });
 windowRef.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 windowRef.webContents.on('will-navigate',(event,url)=>{
  if(!dashboardURL||!url.startsWith(dashboardURL+'/'))event.preventDefault();
 });
 windowRef.webContents.on('will-redirect',(event,url)=>{
  if(!dashboardURL||!url.startsWith(dashboardURL+'/'))event.preventDefault();
 });
 windowRef.webContents.on('will-attach-webview',event=>event.preventDefault());
 windowRef.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 windowRef.webContents.session.setPermissionCheckHandler(()=>false);
 windowRef.webContents.on('context-menu',event=>event.preventDefault());
 // Avoid a blank application while the local dashboard starts.
 if(recovery){
  void target.loadURL(dashboardURL?RECOVERY_URL:RUNTIME_RECOVERY_URL).catch(error=>showFailure('OpenUI recovery could not load: '+error.message));
 }else void windowRef.loadURL(dashboardURL ?? ('data:text/html;charset=UTF-8,'+encodeURIComponent(
  '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{background:#06051a;color:#7defff;font:16px system-ui;display:grid;place-items:center;min-height:95vh}</style><main>◈ OMH · Starting local workspace…</main>'
 )));
 target.on('closed',()=>{if(windowRef===target){attachmentVault.clear();shareEpoch++;pythonBroker?.invalidate();windowRef=null;}});
}
function menu(){
 const template=[
  {label:'File',submenu:[
   {label:'Open Workspace',click:()=>retryOpenUI()},
   {id:'retry-openui',label:'Retry OpenUI',accelerator:'CmdOrCtrl+R',click:()=>retryOpenUI()},
   {type:'separator'},
   {role:'quit'}
  ]},
  {label:'View',submenu:[{role:'resetZoom'},{role:'zoomIn'},{role:'zoomOut'},
    ...(process.env.OMH_DESKTOP_DEVTOOLS==='1'?[{role:'toggleDevTools'}]:[])]},
  {label:'Window',submenu:[{role:'minimize'},{role:'close'}]},
  {label:'Help',submenu:[{label:'OMH source repository',click:()=>shell.openExternal('https://github.com/tjcrims0nx/openmind-harness')}]}
 ];
 Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
let runtimeShutdown;
function shutdownRuntime(){
 quitting=true;
 dashboardURL=undefined;
 if(runtimeShutdown)return runtimeShutdown;
 const child=runtime;
 if(!child)return Promise.resolve(true);
 runtimeShutdown=new Promise(resolve=>{
  let acknowledged=false,forced=false,finished=false;
  let deadline,hardDeadline;
  const complete=ok=>{
   if(finished)return;
   finished=true;
   clearTimeout(deadline);clearTimeout(hardDeadline);
   child.off('message',onMessage);
   child.off('exit',onExit);
   resolve(ok);
  };
  const onMessage=message=>{
   if(message&&Object.keys(message).length===1&&message.type==='omh-shutdown-complete')acknowledged=true;
  };
  const onExit=(code,signal)=>complete(acknowledged&&!forced&&code===0&&signal===null);
  child.on('message',onMessage);
  child.once('exit',onExit);
  if(child.exitCode!==null||child.signalCode!==null){complete(false);return;}
  // IPC is portable; Windows console signals can terminate without cleanup.
  // A bounded emergency kill is not a successful graceful shutdown.
  deadline=setTimeout(()=>{
   forced=true;
   console.error('OMH runtime graceful shutdown timed out');
   try{child.kill();}catch{}
   hardDeadline=setTimeout(()=>complete(false),3000);
  },15000);
  if(child.connected)child.send({type:'omh-shutdown'},error=>{
   if(error&&!finished)console.error('OMH runtime shutdown IPC unavailable');
  });
 });
 return runtimeShutdown;
}
function stopRuntime(event){
 if(!runtime){quitting=true;dashboardURL=undefined;return;}
 event.preventDefault();
 if(quitting)return;
 void shutdownRuntime().then(ok=>{
  if(ok)app.quit();
  else{console.error('OMH runtime shutdown was not confirmed');app.exit(1);}
 });
}
// Chromium's native singleton lock is scoped to the Electron user-data
// profile. Acquire it before checkpoint restoration or runtime creation.
// Electron-as-Node runtime children execute the dashboard, not this file.
if(!app.requestSingleInstanceLock()){
 // quit() defers teardown. On Windows that lets Chromium initialize OSCrypt
 // and write a second key before the owner has flushed its Local State.
 app.exit(0);
}else{
 app.on('second-instance',()=>{
  if(quitting)return;
  secondInstanceCount++;
  // Ignore all arguments and working-directory data from the new process.
  // Never replace the existing workspace or grant a new privilege.
  const target=windowRef;
  if(target&&!target.isDestroyed()){
   if(target.isMinimized())target.restore();
   target.show();
   target.focus();
  }
 });
 app.on('before-quit',()=>pythonBroker?.invalidate());
 app.on('before-quit',stopRuntime);
 app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
 app.on('activate',()=>{if(!BrowserWindow.getAllWindows().length)createWindow();});
 app.whenReady().then(async()=>{
  app.setAppUserModelId('app.openmind.harness.desktop');
  await restoreChatCheckpoint();
  if(quitting)return;
  menu();
  pythonReady=initializePython();
  createWindow();
  if(process.env.OMH_DESKTOP_SCREENSHOT_DIR)setTimeout(()=>{console.error('OMH desktop screenshot startup timed out');app.exit(1);},70000).unref();
  try{startRuntime();}catch(e){showFailure(e.message);}
 }).catch(error=>{console.error('OMH Electron startup error:',error);app.quit();});
}
