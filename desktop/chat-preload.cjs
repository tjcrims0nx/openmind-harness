'use strict';
const {contextBridge,ipcRenderer}=require('electron');
// Narrow checkpoint and explicit persistence-control interface. Main process
// validates the current top-level workspace origin and payload on every call.
contextBridge.exposeInMainWorld('omhDesktopChat',Object.freeze({
 read:()=>ipcRenderer.sendSync('omh:chat-checkpoint:read'),
 write:(snapshot)=>ipcRenderer.sendSync('omh:chat-checkpoint:write',snapshot)===true,
 persistenceStatus:()=>ipcRenderer.sendSync('omh:chat-persistence:status'),
 changePersistence:(action)=>ipcRenderer.invoke('omh:chat-persistence:change',action)
}));
