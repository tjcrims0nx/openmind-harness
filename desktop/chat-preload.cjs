'use strict';
const {contextBridge,ipcRenderer}=require('electron');
// Narrow, synchronous chat privacy interface. Main process
// validates the current top-level workspace origin and payload on every call.
contextBridge.exposeInMainWorld('omhDesktopChat',Object.freeze({
 read:()=>ipcRenderer.sendSync('omh:chat-checkpoint:read'),
 write:(snapshot,revision)=>ipcRenderer.sendSync('omh:chat-checkpoint:write',snapshot,revision)===true,
 privacy:()=>ipcRenderer.sendSync('omh:chat-checkpoint:privacy'),
 admit:(snapshot,revision)=>ipcRenderer.sendSync('omh:chat-checkpoint:admit',snapshot,revision),
 changePrivacy:(command,id,revision,current)=>ipcRenderer.sendSync('omh:chat-checkpoint:change-privacy',command,id,revision,current)
}));

contextBridge.exposeInMainWorld('omhCamera',Object.freeze({request:()=>ipcRenderer.invoke('omh:request-camera')}));

contextBridge.exposeInMainWorld('omhDesktopPython',Object.freeze({
 available:()=>ipcRenderer.invoke('omh:python:available'),
 run:request=>ipcRenderer.invoke('omh:python:run',request),
 stop:()=>ipcRenderer.invoke('omh:python:stop')
}));

// Only the trusted main frame may invoke these fixed operations. No environment, URL-fetch or key readback API.
contextBridge.exposeInMainWorld('omhPersonalProviders',Object.freeze({
 info:()=>ipcRenderer.invoke('omh:personal:info'),
 configure:q=>ipcRenderer.invoke('omh:personal:configure',q),
 discover:q=>ipcRenderer.invoke('omh:personal:discover',q),
 send:q=>ipcRenderer.invoke('omh:personal:send',q),
 forget:q=>ipcRenderer.invoke('omh:personal:forget',q),
 stop:q=>ipcRenderer.invoke('omh:personal:stop',q),
 onDelta:callback=>{
  const forward=(_event,value)=>callback(value);
  ipcRenderer.on('omh:personal:delta',forward);
  return ()=>ipcRenderer.removeListener('omh:personal:delta',forward);
 }
}));
