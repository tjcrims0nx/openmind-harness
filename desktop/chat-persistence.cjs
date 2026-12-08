'use strict';
const {openChatVault}=require('./chat-vault-store.cjs');
// All calls originate in the main process. Serializing save/enable/delete
// prevents a queued checkpoint from recreating a deleted vault.
function createChatPersistence(options){
 let vault=null,state='off',latest=null,saved=null,timer=null,queue=Promise.resolve(),pending=0;
 function serial(fn){
  pending++;
  const job=queue.then(fn);
  queue=job.catch(()=>{}).finally(()=>{pending--;});
  return job;
 }
 function status(){return {state,pending:pending>0||timer!==null||state==='on'&&latest!==saved};}
 function cancelTimer(){if(timer!==null){clearTimeout(timer);timer=null;}}
 function remember(snapshot){latest=JSON.stringify(snapshot);}
 async function init(){
  try{
   vault=await openChatVault({...options,consent:true,existingOnly:true});
   if(!vault)return null;
   const value=await vault.load();
   if(!value){vault=null;return null;}
   remember(value);saved=latest;state='on';return value;
  }catch{state='error';return null;}
 }
 async function persist(){
  if(state!=='on'||!vault||latest===null||latest===saved)return;
  const value=latest;
  try{await vault.save(JSON.parse(value));saved=value;}
  catch{state='error';}
 }
 function update(snapshot){
  remember(snapshot);
  if(state!=='on'||latest===saved)return;
  cancelTimer();
  timer=setTimeout(()=>{timer=null;void serial(persist);},1200);
 }
 function enable(snapshot){
  return serial(async()=>{
   if(state==='on')return status();
   if(state==='error')return status(); // Explicit deletion/recovery required, no overwrite.
   try{
    vault=await openChatVault({...options,consent:true});
    // Preserve existing data if another process created a vault before opt-in.
    if(await vault.load()){state='error';return status();}
    if(latest===null)remember(snapshot);
    const value=latest;
    await vault.save(JSON.parse(value));saved=value;state='on';
    if(latest!==saved)await persist();
   }catch{state='error';}
   return status();
  });
 }
 function disable(){
  cancelTimer();
  return serial(async()=>{
   // Do not allow queued updates to write after confirmed deletion.
   state='deleting';
   try{
    const target=vault||await openChatVault({...options,consent:true,existingOnly:true,deleteOnly:true});
    if(target)await target.clear({confirmed:true});
    vault=null;saved=null;state='off';
   }catch{state='error';}
   return status();
  });
 }
 function flush(){
  cancelTimer();
  return serial(persist);
 }
 return Object.freeze({init,status,update,enable,disable,flush});
}
module.exports={createChatPersistence};
