'use strict';
const {contextBridge,ipcRenderer}=require('electron');
// Narrow, synchronous chat privacy interface. Main process
// validates the current top-level workspace origin and payload on every call.
contextBridge.exposeInMainWorld('omhDesktopChat',Object.freeze({
 read:()=>ipcRenderer.sendSync('omh:chat-checkpoint:read'),
 write:(snapshot,revision)=>ipcRenderer.sendSync('omh:chat-checkpoint:write',snapshot,revision)===true,
 privacy:()=>ipcRenderer.sendSync('omh:chat-checkpoint:privacy'),
 changePrivacy:(command,id,revision)=>ipcRenderer.sendSync('omh:chat-checkpoint:change-privacy',command,id,revision)
}));

contextBridge.exposeInMainWorld('omhCamera',Object.freeze({request:()=>ipcRenderer.invoke('omh:request-camera')}));

contextBridge.exposeInMainWorld('omhDesktopPython',Object.freeze({
 available:()=>ipcRenderer.invoke('omh:python:available'),
 run:request=>ipcRenderer.invoke('omh:python:run',request),
 stop:()=>ipcRenderer.invoke('omh:python:stop')
}));
