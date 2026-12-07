'use strict';
const {contextBridge,ipcRenderer}=require('electron');
// Narrow, synchronous, memory-only checkpoint interface. Main process
// validates the current top-level workspace origin and payload on every call.
contextBridge.exposeInMainWorld('omhDesktopChat',Object.freeze({
 read:()=>ipcRenderer.sendSync('omh:chat-checkpoint:read'),
 write:(snapshot)=>ipcRenderer.sendSync('omh:chat-checkpoint:write',snapshot)===true
}));
