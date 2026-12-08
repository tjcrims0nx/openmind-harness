'use strict';
// Executed by real Electron, not Node or a fake key-store adapter.
// The two phases run in separate Electron processes against the same fixture.
const {app}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {join,isAbsolute}=require('node:path');
const {openChatVault}=require('./chat-vault-store.cjs');
const {createChatPersistence}=require('./chat-persistence.cjs');
const root=process.env.OMH_VAULT_TEST_ROOT;
const phase=process.env.OMH_VAULT_TEST_PHASE;
const checkpoint={providerId:'gemini',draft:'fixture private draft',history:[{role:'user',content:'fixture private prompt'},{role:'assistant',content:'fixture private reply'}]};
async function main(){
 assert.ok(root&&isAbsolute(root));
 await fs.mkdir(root,{recursive:true,mode:0o700});
 const profile=join(root,phase==='insecure'?'insecure-profile':'profile');
 await fs.mkdir(profile,{mode:0o700,recursive:true});
 const electronProfile=join(root,'electron-profile');
 await fs.mkdir(electronProfile,{mode:0o700,recursive:true});
 app.setName('OMH Chat Vault CI');
 app.setPath('userData',electronProfile);
 await app.whenReady();
 const dir=join(profile,'chat-vault-v1'),file=join(dir,'checkpoint.json');
 if(phase==='insecure'){
  assert.equal(process.platform,'linux');
  await assert.rejects(openChatVault({profile,consent:true}),/Secure key store unavailable/);
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
  console.log('PASS: actual Electron basic_text rejected, no vault created');
  return;
 }
 const scope='a'.repeat(64);
 const controller=createChatPersistence({profile,workspaceScope:scope});
 if(phase==='write'){
  assert.equal(await openChatVault({profile}),null);
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
  const vault=await openChatVault({profile,consent:true});
  assert.equal(await vault.load(),null);
  await vault.save(checkpoint);
  assert.deepEqual(await vault.load(),checkpoint);
  const original=await fs.readFile(file);
  for(const marker of ['fixture private draft','fixture private prompt','fixture private reply'])assert.ok(!original.includes(marker));
  assert.ok(['dpapi','gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(JSON.parse(original).backend));
  await assert.rejects(vault.clear(),/confirmation/);
  const lock=join(dir,'writer.lock');
  await fs.mkdir(lock,{mode:0o700});
  await assert.rejects(vault.save(checkpoint),/locked/);
  await fs.rmdir(lock);
  // A corrupted checkpoint must not be replaced by a new save.
  const data=JSON.parse(original);
  const sealed=JSON.parse(Buffer.from(data.sealed,'base64'));
  const body=Buffer.from(sealed.body,'base64');body[0]^=1;
  sealed.body=body.toString('base64');
  data.sealed=Buffer.from(JSON.stringify(sealed)).toString('base64');
  const corrupt=Buffer.from(JSON.stringify(data));
  await fs.writeFile(file,corrupt);
  await assert.rejects(vault.load(),/unreadable/);
  await assert.rejects(vault.save(checkpoint),/unreadable/);
  assert.deepEqual(await fs.readFile(file),corrupt);
  await fs.writeFile(file,original); // Explicit repair of the disposable fixture only.
  const alternate=join(root,'alternate');
  await fs.mkdir(alternate,{mode:0o700});
  const different=await openChatVault({profile:alternate,consent:true});
  await different.save(checkpoint);
  const otherFile=join(alternate,'chat-vault-v1','checkpoint.json');
  await fs.writeFile(otherFile,original);
  await assert.rejects(different.load(),/unreadable/);
  await different.clear({confirmed:true});
  if(process.platform==='linux'){
   await fs.chmod(file,0o644);
   await assert.rejects(vault.load(),/permissions/);
   await fs.chmod(file,0o600);
  }
  await vault.save(checkpoint);
  assert.deepEqual(await vault.load(),checkpoint);
  assert.deepEqual((await fs.readdir(dir)).sort(),['checkpoint.json']);
  console.log('PASS: real OS key protection, atomic replacement, exclusive writer, corruption preservation, profile binding');
  assert.equal(await controller.init(),null);
  controller.update(checkpoint);
  assert.equal(controller.status().state,'off');
  await controller.flush();
  await assert.rejects(fs.stat(join(profile,'chat-vault-v1-'+scope)),{code:'ENOENT'});
  await controller.enable(checkpoint);
  assert.equal(controller.status().state,'on');
  controller.update({...checkpoint,draft:'queued draft one'});
  controller.update({...checkpoint,draft:'queued draft two'});
  await controller.flush();
  assert.equal(controller.status().state,'on');
  console.log('PASS: consent gate and latest queued checkpoint flushed');
 }else if(phase==='read'){
  const vault=await openChatVault({profile,consent:true});
  assert.deepEqual(await vault.load(),checkpoint);
  await vault.clear({confirmed:true});
  assert.equal(await vault.load(),null);
  assert.deepEqual(await fs.readdir(dir),[]);
  console.log('PASS: separate Electron process restored exact conversation and draft, explicit deletion verified');
  assert.deepEqual(await controller.init(),{...checkpoint,draft:'queued draft two'});
  const differentWorkspace=createChatPersistence({profile,workspaceScope:'b'.repeat(64)});
  assert.equal(await differentWorkspace.init(),null);
  assert.equal(differentWorkspace.status().state,'off');
  controller.update({...checkpoint,draft:'must not recreate deleted vault'});
  await controller.disable();
  await controller.flush();
  assert.equal(controller.status().state,'off');
  const afterDeletion=createChatPersistence({profile,workspaceScope:scope});
  assert.equal(await afterDeletion.init(),null);
  assert.equal(afterDeletion.status().state,'off');
  console.log('PASS: controller restart restoration, workspace isolation, deletion prevents queued recreation');
 }else throw Error('Unknown test phase');
}
main().then(()=>app.exit(0)).catch(e=>{console.error('Vault OS acceptance failed:',e.message);app.exit(1);});
