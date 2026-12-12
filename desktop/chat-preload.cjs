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

contextBridge.exposeInMainWorld('omhDesktopAttachments',Object.freeze({
 pick:()=>ipcRenderer.invoke('omh:attachments:pick'),
 remove:id=>ipcRenderer.invoke('omh:attachments:remove',id),
 clear:()=>ipcRenderer.invoke('omh:attachments:clear'),
 save:id=>ipcRenderer.invoke('omh:files:save',id),
 listSaved:()=>ipcRenderer.invoke('omh:files:list'),
 searchSaved:query=>ipcRenderer.invoke('omh:files:search',query),
 previewSaved:id=>ipcRenderer.invoke('omh:files:preview',id),
 removeSaved:id=>ipcRenderer.invoke('omh:files:remove',id),
 approveSend:request=>ipcRenderer.invoke('omh:files:approve-send',request)
}));

contextBridge.exposeInMainWorld('omhDesktopPython',Object.freeze({
 available:()=>ipcRenderer.invoke('omh:python:available'),
 run:request=>ipcRenderer.invoke('omh:python:run',request),
 stop:()=>ipcRenderer.invoke('omh:python:stop')
}));
