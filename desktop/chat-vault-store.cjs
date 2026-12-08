'use strict';
// Main-process-only storage. The caller supplies an existing trusted profile
// directory and explicit consent. No renderer path input, plaintext fallback,
// auto-enabling, or automatic replacement of unreadable data.
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const {join,resolve,isAbsolute}=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {sealCheckpoint,openCheckpoint,secureBackend}=require('./chat-vault.cjs');
const exec=promisify(execFile);
const MAX=9*1024*1024;
const windows=process.platform==='win32';
// Windows does not enforce POSIX mode bits. Inspect native ACLs and reject
// reparse points. Only initialize an ACL on a newly created empty vault dir.
const aclScript=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$stage='identity'
try {
$p=$env:OMH_VAULT_ACL_PATH
$stage='inspect'
$attributes=[System.IO.File]::GetAttributes($p)
if ($attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Reparse point' }
$isDirectory=[bool]($attributes -band [System.IO.FileAttributes]::Directory)
$stage='identity'
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User
$trusted=@($me.Value,'S-1-5-18','S-1-5-32-544')
if ($env:OMH_VAULT_ACL_MODE -eq 'initialize') {
 if (!$isDirectory) { throw 'Expected directory' }
 $stage='construct'
 $acl=[Security.AccessControl.DirectorySecurity]::new()
 $acl.SetAccessRuleProtection($true,$false)
 $acl.SetOwner($me)
 foreach ($id in $trusted) {
  $sid=[Security.Principal.SecurityIdentifier]::new($id)
  $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,
    [Security.AccessControl.FileSystemRights]::FullControl,
    ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),
    [Security.AccessControl.PropagationFlags]::None,
    [Security.AccessControl.AccessControlType]::Allow)
  $acl.AddAccessRule($rule)
 }
 $stage='apply'
 [System.IO.Directory]::SetAccessControl($p,$acl)
}
$stage='read'
if ($isDirectory) { $acl=[System.IO.Directory]::GetAccessControl($p) } else { $acl=[System.IO.File]::GetAccessControl($p) }
$stage='verify'
if ($trusted -notcontains ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value)) { throw 'Untrusted owner' }
$writeMask=([Security.AccessControl.FileSystemRights]::WriteData -bor
 [Security.AccessControl.FileSystemRights]::AppendData -bor
 [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor
 [Security.AccessControl.FileSystemRights]::WriteAttributes -bor
 [Security.AccessControl.FileSystemRights]::Delete -bor
 [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
 [Security.AccessControl.FileSystemRights]::ChangePermissions -bor
 [Security.AccessControl.FileSystemRights]::TakeOwnership)
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
 if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or $trusted -contains $rule.IdentityReference.Value) { continue }
 if ($env:OMH_VAULT_ACL_MODE -ne 'profile' -or ($rule.FileSystemRights -band $writeMask)) { throw 'Untrusted ACL' }
}
[Console]::Out.WriteLine('ACL_OK')
} catch {
 [Console]::Out.WriteLine('ACL_STAGE:'+$stage)
 exit 1
}
`;
async function windowsAcl(path,mode){
 if(!windows)return;
 const root=process.env.SystemRoot||process.env.SYSTEMROOT;
 if(!root||!isAbsolute(root))throw Error('Windows system path unavailable');
 const executable=join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const env={SystemRoot:root,WINDIR:root,PATH:join(root,'System32')+';'+root,
  OMH_VAULT_ACL_PATH:path,OMH_VAULT_ACL_MODE:mode};
 for(const name of ['TEMP','TMP','USERPROFILE','HOMEDRIVE','HOMEPATH','APPDATA','LOCALAPPDATA','ProgramData','ProgramFiles','ProgramFiles(x86)','CommonProgramFiles','PSModulePath']){
  if(process.env[name])env[name]=process.env[name];
 }
 try{
  const operation=exec(executable,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(aclScript,'utf16le').toString('base64')],{
   windowsHide:true,timeout:30000,maxBuffer:16384,env
  });
  operation.child.stdin.end();
  const {stdout}=await operation;
  if(stdout.trim()!=='ACL_OK')throw Error('Unexpected ACL response');
 }catch(e){
  const stage=String(e.stdout||'').match(/ACL_STAGE:(identity|inspect|construct|apply|read|verify)(?:\r?\n|$)/)?.[1];
  throw Error('Vault ACL or reparse-point validation failed ('+mode+':'+(stage||(e.killed?'timeout':'helper-failed'))+')');
 }
}
async function inspect(path,type,mode='private'){
 const s=await fs.lstat(path);
 if(s.isSymbolicLink()||(type==='directory'?!s.isDirectory():!s.isFile()||s.nlink!==1))throw Error('Unsafe vault path');
 if(windows)await windowsAcl(path,mode);
 else if(s.uid!==process.getuid()||(s.mode&(mode==='profile'?0o022:0o077)))throw Error('Unsafe vault permissions');
 return s;
}
async function absent(path){
 try{await fs.lstat(path);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}
}
function currentBackend(){
 // Electron 45's synchronous API has documented backend introspection.
 // Refuse if that API disappears rather than selecting an unverified fallback.
 const {safeStorage}=require('electron');
 if(!safeStorage||typeof safeStorage.isEncryptionAvailable!=='function'||
    typeof safeStorage.encryptString!=='function'||typeof safeStorage.decryptString!=='function')throw Error('Secure key store unavailable');
 const available=safeStorage.isEncryptionAvailable();
 const backend=windows?'dpapi':safeStorage.getSelectedStorageBackend?.();
 if(!secureBackend(process.platform,available,backend))throw Error('Secure key store unavailable');
 return {safeStorage,backend};
}
function decode(s,max){
 if(typeof s!=='string'||s.length>Math.ceil(max/3)*4)throw Error('Invalid vault encoding');
 const b=Buffer.from(s,'base64');
 if(!b.length||b.length>max||b.toString('base64')!==s)throw Error('Invalid vault encoding');
 return b;
}
async function readBounded(path){
 const before=await inspect(path,'file');
 if(before.size<1||before.size>MAX)throw Error('Vault size invalid');
 const f=await fs.open(path,constants.O_RDONLY|(windows?0:constants.O_NOFOLLOW));
 try{
  const s=await f.stat();
  if(!s.isFile()||s.nlink!==1||s.dev!==before.dev||s.ino!==before.ino||s.size<1||s.size>MAX)throw Error('Vault file changed');
  const bytes=Buffer.alloc(s.size+1);
  let n=0;
  while(n<bytes.length){const r=await f.read(bytes,n,bytes.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
  if(n!==s.size)throw Error('Vault file changed');
  return bytes.subarray(0,n);
 }finally{await f.close();}
}
async function syncDirectory(path){
 if(windows)return; // File fsync + rename; Node lacks portable Windows directory fsync.
 const f=await fs.open(path,constants.O_RDONLY|constants.O_DIRECTORY);
 try{await f.sync();}finally{await f.close();}
}
async function openChatVault({profile,consent,workspaceScope,existingOnly=false,deleteOnly=false}={}){
 if(workspaceScope!==undefined&&(typeof workspaceScope!=='string'||!/^\w{64}$/.test(workspaceScope)||!/^[a-f0-9]+$/.test(workspaceScope)))throw Error('Invalid trusted workspace scope');
 if(consent!==true)return null;
 if(typeof profile!=='string'||!isAbsolute(profile))throw Error('Trusted absolute profile required');
 const vaultName=workspaceScope?'chat-vault-v1-'+workspaceScope:'chat-vault-v1';
 if((existingOnly||deleteOnly)&&await absent(join(profile,vaultName,'checkpoint.json')))return null;
 // No new directory when secure storage is unavailable.
 if(!deleteOnly)currentBackend();
 await inspect(resolve(profile),'directory','profile');
 const root=await fs.realpath(profile);
 const dir=join(root,vaultName),file=join(dir,'checkpoint.json'),lock=join(dir,'writer.lock');
 const scope=createHash('sha256').update(windows?root.toLowerCase():root).update(workspaceScope||'').digest('hex');
 let created=false;
 try{await fs.mkdir(dir,{mode:0o700});created=true;}catch(e){if(e.code!=='EEXIST')throw e;}
 try{
  if(created&&windows)await windowsAcl(dir,'initialize');
  await inspect(dir,'directory');
  if(await fs.realpath(dir)!==dir)throw Error('Vault directory redirected');
 }catch(e){if(created)await fs.rmdir(dir).catch(()=>{});throw e;}
 async function exclusive(fn){
  await inspect(root,'directory','profile');
  await inspect(dir,'directory');
  if(await fs.realpath(dir)!==dir)throw Error('Vault directory redirected');
  try{await fs.mkdir(lock,{mode:0o700});}catch(e){
   if(e.code==='EEXIST')throw Error('Vault locked; explicit offline recovery required');
   throw e;
  }
  try{await inspect(lock,'directory');return await fn();}
  finally{await fs.rmdir(lock);}
 }
 async function read(){
  if(await absent(file))return null;
  const raw=await readBounded(file);
  let key;
  try{
   const data=JSON.parse(raw.toString('utf8'));
   const {safeStorage,backend}=currentBackend();
   if(!data||Object.keys(data).sort().join(',')!=='backend,sealed,v,wrapped'||data.v!==1||data.backend!==backend)throw Error('Vault format or backend changed');
   key=decode(safeStorage.decryptString(decode(data.wrapped,8192)),32);
   if(key.length!==32)throw Error('Invalid vault key');
   return openCheckpoint(decode(data.sealed,6*1024*1024),key,scope);
  }catch{throw Error('Vault unreadable; original checkpoint preserved');}
  finally{if(key)key.fill(0);}
 }
 async function save(value){
  return exclusive(async()=>{
   await read(); // Never silently overwrite an unreadable existing checkpoint.
   const {safeStorage,backend}=currentBackend();
   const key=randomBytes(32);
   let bytes;
   try{
    const sealed=sealCheckpoint(value,key,scope);
    const wrapped=safeStorage.encryptString(key.toString('base64'));
    if(!Buffer.isBuffer(wrapped)||!wrapped.length||wrapped.length>8192)throw Error('Invalid wrapped key');
    bytes=Buffer.from(JSON.stringify({v:1,backend,wrapped:wrapped.toString('base64'),sealed:sealed.toString('base64')}),'utf8');
   }finally{key.fill(0);}
   if(bytes.length>MAX)throw Error('Vault size invalid');
   const tmp=join(dir,'pending-'+randomBytes(16).toString('hex'));
   let f,owned=false;
   try{
    f=await fs.open(tmp,'wx',0o600);owned=true;
    await f.writeFile(bytes);await f.sync();await f.close();f=null;
    await inspect(tmp,'file');
    if(!(await absent(file)))await inspect(file,'file');
    await fs.rename(tmp,file);owned=false;
    await syncDirectory(dir);
   }finally{
    if(f)await f.close();
    if(owned)await fs.unlink(tmp);
   }
  });
 }
 async function clear({confirmed}={}){
  if(confirmed!==true)throw Error('Explicit deletion confirmation required');
  return exclusive(async()=>{
   if(!(await absent(file))){await inspect(file,'file');await fs.unlink(file);await syncDirectory(dir);}
  });
 }
 return Object.freeze(deleteOnly?{clear}:{load:()=>exclusive(read),save,clear});
}
module.exports={openChatVault};
