'use strict';
const assert=require('node:assert/strict');
const {_electron}=require('playwright-core');
const {mkdtemp,mkdir,readdir,readFile,writeFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join,isAbsolute}=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const exec=promisify(execFile);
const windows=process.platform==='win32';
const enableTitle='Save conversations on this device?';
const deleteTitle='Delete saved conversation?';
const ps=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class OmhNative {
 public delegate bool Callback(IntPtr h, IntPtr p);
 [DllImport("user32.dll")] public static extern bool EnumWindows(Callback f, IntPtr p);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
 [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Callback f, IntPtr p);
 [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
 public static bool ClickNamedButton(IntPtr parent,string label) {
  var matches=new List<IntPtr>();
  EnumChildWindows(parent,(h,p)=>{
   var cls=new StringBuilder(256); GetClassName(h,cls,cls.Capacity);
   var name=new StringBuilder(512); GetWindowText(h,name,name.Capacity);
   if(cls.ToString().Equals("Button",StringComparison.OrdinalIgnoreCase) &&
      name.ToString().Replace("&","")==label && IsWindowVisible(h) && IsWindowEnabled(h)) matches.Add(h);
   return true;
  },IntPtr.Zero);
  return matches.Count==1 && PostMessage(matches[0],0x00F5,IntPtr.Zero,IntPtr.Zero);
 }
 public static string Inventory(uint target,string title) {
  int visible=0,owned=0,dialogs=0,exact=0;
  EnumWindows((h,p)=>{
   if(!IsWindowVisible(h)) return true;
   visible++;
   uint pid; GetWindowThreadProcessId(h,out pid);
   var owner=GetWindow(h,4);
   uint ownerPid=0; if(owner!=IntPtr.Zero) GetWindowThreadProcessId(owner,out ownerPid);
   if(pid==target || ownerPid==target) owned++;
   var cls=new StringBuilder(256); GetClassName(h,cls,cls.Capacity);
   if(cls.ToString()=="#32770") dialogs++;
   var name=new StringBuilder(512); GetWindowText(h,name,name.Capacity);
   if(name.ToString()==title) exact++;
   return true;
  },IntPtr.Zero);
  return "visible="+visible+";owned="+owned+";dialogs="+dialogs+";exact="+exact;
 }
 public static IntPtr[] Dialogs(uint target,string title,IntPtr parent) {
  var result=new List<IntPtr>();
  EnumWindows((h,p)=>{
   uint pid; GetWindowThreadProcessId(h,out pid);
   if(!IsWindowVisible(h)) return true;
   var cls=new StringBuilder(256); GetClassName(h,cls,cls.Capacity);
   var name=new StringBuilder(512); GetWindowText(h,name,name.Capacity);
   var owner=GetWindow(h,4);
   uint ownerPid=0; if(owner!=IntPtr.Zero) GetWindowThreadProcessId(owner,out ownerPid);
   if(h!=parent && (pid==target || ownerPid==target || owner==parent) && name.ToString()==title) result.Add(h);
   return true;
  },IntPtr.Zero);
  return result.ToArray();
 }
}
'@
$pidValue=[uint32]$env:OMH_DIALOG_PID
$parent=[IntPtr]::new([long]::Parse($env:OMH_DIALOG_PARENT))
$title=$env:OMH_DIALOG_TITLE
$button=$env:OMH_DIALOG_BUTTON
$message=$env:OMH_DIALOG_MESSAGE
$matched=0
$found=0
$deadline=[DateTime]::UtcNow.AddSeconds(30)
$tree=[System.Windows.Automation.TreeScope]::Descendants
$inventoryAt=[DateTime]::MinValue
while ([DateTime]::UtcNow -lt $deadline) {
 [Console]::WriteLine('WIN_NATIVE_STAGE:enumerate')
 if ([DateTime]::UtcNow -ge $inventoryAt) {
  [Console]::WriteLine('WIN_NATIVE_INVENTORY:'+ [OmhNative]::Inventory($pidValue,$title))
  $inventoryAt=[DateTime]::UtcNow.AddSeconds(5)
 }
 $handles=@([OmhNative]::Dialogs($pidValue,$title,$parent))
 [Console]::WriteLine('WIN_NATIVE_STAGE:enumerated')
 if ($handles.Count -gt 1) { throw 'Ambiguous native dialog' }
 foreach ($handle in $handles) {
  $matched=1
  [Console]::WriteLine('WIN_NATIVE_STAGE:matched-handle')
  if ([OmhNative]::ClickNamedButton($handle,$button)) {
   [Console]::WriteLine('NATIVE_BUTTON_INVOKED')
   exit 0
  }
  [Console]::WriteLine('WIN_NATIVE_STAGE:from-handle')
  $window=[System.Windows.Automation.AutomationElement]::FromHandle($handle)
  [Console]::WriteLine('WIN_NATIVE_STAGE:find-button')
  $item=$window.FindFirst($tree,[System.Windows.Automation.AndCondition]::new(
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$button),
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)))
  [Console]::WriteLine('WIN_NATIVE_STAGE:button-lookup-returned')
  if ($item -and $item.Current.IsEnabled) {
   $found=1
   $pattern=$item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
   [Console]::WriteLine('WIN_NATIVE_STAGE:invoke')
   $pattern.Invoke()
   [Console]::WriteLine('WIN_NATIVE_STAGE:invoke-returned')
   [Console]::WriteLine('NATIVE_BUTTON_INVOKED')
   exit 0
  }
 }
 Start-Sleep -Milliseconds 250
}
[Console]::WriteLine('NATIVE_DIAG:matched='+$matched+';button='+$found)
exit 1
`;
async function nativeButton(pid,title,button,message,parent){
 try{
 if(windows){
  const root=process.env.SystemRoot||process.env.SYSTEMROOT;
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SYSTEMROOT|WINDIR|PATH|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|HOMEDRIVE|HOMEPATH|PSModulePath)$/i.test(k)));
  Object.assign(env,{OMH_DIALOG_PID:String(pid),OMH_DIALOG_PARENT:parent,OMH_DIALOG_TITLE:title,OMH_DIALOG_BUTTON:button,OMH_DIALOG_MESSAGE:message});
  const run=exec(join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ps,'utf16le').toString('base64')],{env,windowsHide:true,timeout:45000});
  run.child.stdin.end();
  assert.equal((await run).stdout.trim().split(/\r?\n/).filter(line=>!/^WIN_NATIVE_STAGE:[a-z-]+$/.test(line)&&!/^WIN_NATIVE_INVENTORY:visible=\d+;owned=\d+;dialogs=\d+;exact=\d+$/.test(line)).join('\n'),'NATIVE_BUTTON_INVOKED');
 }else{
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|XDG_DATA_HOME|NO_AT_BRIDGE|GTK_MODULES|LANG)$/i.test(k)));
  const run=await exec('/usr/bin/python3',[join(__dirname,'native-vault-dialog.py'),title,button,message,String(pid),parent],{env,timeout:45000});
  assert.equal(run.stdout.trim(),'NATIVE_BUTTON_INVOKED');
 }
 }catch(e){
  const inventory=String(e.stdout||'').match(/WIN_NATIVE_INVENTORY:visible=\d+;owned=\d+;dialogs=\d+;exact=\d+/g)||[];
  for(const entry of inventory.slice(-6))console.error(entry);
  const stages=String(e.stdout||'').match(/^WIN_NATIVE_STAGE:(?:enumerate|enumerated|matched-handle|from-handle|find-button|button-lookup-returned|invoke|invoke-returned)$/gm)||[];
  if(stages.length)console.error('Windows native last stage: '+stages.at(-1));
  const fixed=String(e.stdout||'').match(/NATIVE_DIAG:matched=[01];button=[01]/)?.[0];
  console.error('Native dialog driver: '+(fixed||(e.killed?'timeout':'helper-failed')));
  throw Error('Native dialog action failed');
 }
}
async function main(){
 let stage='setup',app,root;
 const key=process.env.GEMINI_API_KEY;
 const output=process.env.OMH_TEST_OUTPUT;
 assert.ok(key&&output&&isAbsolute(output));
 assert.ok(process.env.OMH_TEST_APP&&isAbsolute(process.env.OMH_TEST_APP));
 assert.match(process.env.OMH_TEST_COMMIT||'',/^[a-f0-9]{40}$/);
 assert.match(process.env.OMH_TEST_PACKAGE_SHA256||'',/^[a-f0-9]{64}$/);
 root=await mkdtemp(join(windows?process.env.LOCALAPPDATA:tmpdir(),'omh-installed-vault-'));
 const profile=join(root,'profile');
 const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>/^(HOME|PATH|DISPLAY|XAUTHORITY|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CONFIG_HOME|XDG_DATA_HOME|NO_AT_BRIDGE|GTK_MODULES)$/i.test(name)));
 Object.assign(env,{GEMINI_API_KEY:key,OMH_WORKSPACE:join(root,'workspace'),OMH_STATE_DIR:join(root,'state'),OMH_NATIVE_CONSENT_DIAGNOSTICS:'1'});
 await mkdir(output,{recursive:true});
 await mkdir(profile,{mode:0o700});
 async function launch(){
  app=await _electron.launch({executablePath:process.env.OMH_TEST_APP,args:['--disable-gpu','--user-data-dir='+profile,...(windows?[]:['--password-store=gnome-libsecret'])],env,timeout:45000});
  let traceBuffer='';
  app.process().stdout?.on('data',chunk=>{
   traceBuffer+=String(chunk);
   const lines=traceBuffer.split('\n');traceBuffer=lines.pop().slice(-256);
   for(const line of lines){
    const marker=line.trim().match(/^OMH_NATIVE_CONSENT:(handler-entered|sender-rejected|vault-unavailable|dialog-busy|invalid-action|state-rejected|dialog-requested|dialog-returned)$/);
    if(marker)console.log(marker[0]);
   }
  });
  const page=await app.firstWindow({timeout:45000});
  // CDP can see a renderer before its native BrowserWindow is shown.
  // Require the actual installed workspace to be visible before native UI tests.
  await page.waitForFunction(()=>document.visibilityState==='visible',null,{timeout:45000});
  const nativeWindow=await app.browserWindow(page);
  await nativeWindow.evaluate(async win=>{
   const deadline=Date.now()+15000;
   while(!win.isVisible()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
   if(!win.isVisible())throw new Error('Native workspace window not visible');
   if(win.isMinimized())throw new Error('Native workspace window minimized');
  });
  await page.locator('.omh-shell .composer #message').waitFor({timeout:45000});
  assert.match(page.url(),/^http:\/\/127\.0\.0\.1:\d+\//);
  await page.waitForFunction(()=>{const opt=document.querySelector('#chat-provider option[value="gemini"]');return !!opt&&!opt.disabled;},null,{timeout:30000});
  return page;
 }
 async function close(){
  await app.close();app=null;
 }
 async function status(page,state,settled=true){
  await page.waitForFunction(({state,settled})=>{const s=window.omhDesktopChat?.persistenceStatus();return s?.state===state&&(!settled||!s.pending);},{state,settled},{timeout:120000});
 }
 async function settings(page){console.log('Opening OpenUI settings');await page.getByRole('button',{name:'Settings',exact:true}).click();await page.locator('#chat-storage-title').waitFor();console.log('Storage settings visible');}
 async function action(page,kind,confirm){
  const title=kind==='enable'?enableTitle:deleteTitle;
  const button=confirm?(kind==='enable'?'Enable encrypted storage':'Delete saved copy'):'Cancel';
  const message=kind==='enable'?'Enable encrypted local chat storage?':'Delete the saved conversation and turn off disk storage?';
  console.log('Opening native dialog: '+kind+' '+(confirm?'confirm':'cancel'));
  const control=page.locator('#chat-storage-'+kind);
  await control.waitFor({state:'visible',timeout:30000});
  assert.ok(await control.isEnabled(),'Native consent control is disabled before click');
  await page.evaluate(kind=>{
   const control=document.querySelector('#chat-storage-'+kind);
   control.addEventListener('click',()=>console.info('OMH_NATIVE_DIAG:renderer-click'),{once:true,capture:true});
  },kind);
  const onConsole=msg=>{if(msg.text()==='OMH_NATIVE_DIAG:renderer-click')console.log(msg.text());};
  page.on('console',onConsole);
  const mainPid=await app.evaluate(()=>process.pid);
  const handleHex=await (await app.browserWindow(page)).evaluate(win=>win.getNativeWindowHandle().toString('hex'));
  assert.match(handleHex,/^(?:[a-f0-9]{8}|[a-f0-9]{16})$/);
  const handle=Buffer.from(handleHex,'hex');
  const parent=(handle.length===8?handle.readBigUInt64LE():BigInt(handle.readUInt32LE())).toString();
  assert.notEqual(parent,'0');
  assert.ok(Number.isSafeInteger(mainPid)&&mainPid>0);
  console.log('Native driver PID matches launcher: '+(mainPid===app.process().pid));
  const action=control.click({timeout:30000}).then(()=>console.log('OMH_NATIVE_DIAG:click-completed'),error=>{console.log('OMH_NATIVE_DIAG:click-failed');throw error;});
  // Start the native driver concurrently: the modal can block a CDP click.
  try{await Promise.all([action,nativeButton(mainPid,title,button,message,parent)]);}finally{page.off('console',onConsole);}
  console.log('Native dialog button invoked');
  await page.waitForFunction(kind=>!document.querySelector('#chat-storage-'+kind)?.disabled,kind,{timeout:120000});
 }
 async function vaultFiles(){
  const dirs=(await readdir(profile,{withFileTypes:true})).filter(e=>e.isDirectory()&&/^chat-vault-v1-[a-f0-9]{64}$/.test(e.name));
  assert.ok(dirs.length<=1);
  if(!dirs.length)return [];
  return (await readdir(join(profile,dirs[0].name))).map(n=>join(profile,dirs[0].name,n));
 }
 try{
  stage='default-memory-only';
  let page=await launch();
  await status(page,'off');
  assert.deepEqual(await vaultFiles(),[]);
  stage='live-reply';
  await page.locator('#chat-provider').selectOption('gemini');
  const prompt='Reply with exactly the word ORBIT.';
  const draft='Private installed-vault test draft';
  await page.locator('#message').fill(prompt);
  const statuses=[];
  const observe=response=>{
   try{
    const url=new URL(response.url());
    if(url.origin===new URL(page.url()).origin&&response.request().method()==='POST'){
     const code=response.status();
     if(statuses.length<20)statuses.push(code);
    }
   }catch{}
  };
  page.on('response',observe);
  try{
   await page.locator('.composer button[type=submit]').click();
   await page.waitForFunction(()=>document.querySelector('.notice')?.textContent?.startsWith('Response from '),null,{timeout:90000});
  }catch(error){
   console.error('LIVE_REPLY_DIAG:local-post-statuses='+JSON.stringify(statuses));
   const state=await page.evaluate(()=>({noticePresent:!!document.querySelector('.notice'),assistantPresent:!!document.querySelector('.message.assistant'),composerDisabled:!!document.querySelector('.composer button[type=submit]')?.disabled})).catch(()=>null);
   console.error('LIVE_REPLY_DIAG:ui='+JSON.stringify(state));
   throw error;
  }finally{page.off('response',observe);}
  assert.equal(await page.locator('.message.user p').innerText(),prompt);
  assert.match(await page.locator('.message.assistant > div').innerText(),/\bORBIT\b/i);
  await page.locator('#message').fill(draft);
  await page.waitForFunction(d=>window.omhDesktopChat.read()?.draft===d,draft);
  const expected=await page.evaluate(()=>window.omhDesktopChat.read());
  assert.equal(expected.history.length,2);
  assert.deepEqual(await vaultFiles(),[]);
  stage='native-consent-cancel';
  await settings(page);
  await action(page,'enable',false);
  await status(page,'off');
  assert.deepEqual(await vaultFiles(),[]);
  stage='native-consent-enable';
  await action(page,'enable',true);
  await status(page,'on');
  await page.getByRole('button',{name:'Done',exact:true}).click();
  const saved=await vaultFiles();
  assert.equal(saved.length,1);assert.ok(saved[0].endsWith('checkpoint.json'));
  const encrypted=await readFile(saved[0],'utf8');
  for(const marker of [prompt,draft,key,expected.history[1].content])assert.ok(!encrypted.includes(marker),'Plaintext or credential leaked');
  assert.ok(!JSON.stringify(expected).includes(key));
  await page.screenshot({path:join(output,'encrypted-chat-enabled.png')});
  stage='renderer-reload';
  await page.reload();
  await page.waitForFunction(d=>document.querySelector('#message')?.value===d,draft);
  assert.deepEqual(await page.evaluate(()=>window.omhDesktopChat.read()),expected);
  stage='full-restart';
  await close();
  page=await launch();
  await status(page,'on');
  await page.waitForFunction(d=>document.querySelector('#message')?.value===d,draft);
  assert.deepEqual(await page.evaluate(()=>window.omhDesktopChat.read()),expected);
  assert.equal(await page.locator('.message.user p').innerText(),prompt);
  assert.match(await page.locator('.message.assistant > div').innerText(),/\bORBIT\b/i);
  assert.equal(await page.locator('#chat-provider').inputValue(),'gemini');
  await page.screenshot({path:join(output,'restored-after-process-restart.png')});
  stage='native-delete-cancel';
  await settings(page);
  await action(page,'disable',false);
  await status(page,'on');
  assert.equal((await vaultFiles()).length,1);
  stage='native-delete-confirm';
  await action(page,'disable',true);
  await status(page,'off');
  assert.deepEqual(await vaultFiles(),[]);
  await page.getByRole('button',{name:'Done',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.omhDesktopChat.read()),expected);
  await page.locator('#message').fill('Memory-only draft after opt-out');
  await close();
  stage='restart-after-delete';
  page=await launch();
  await status(page,'off');
  assert.equal(await page.locator('.message').count(),0);
  assert.equal(await page.locator('#message').inputValue(),'');
  assert.deepEqual(await vaultFiles(),[]);
  await page.screenshot({path:join(output,'restart-after-deletion.png')});
  await close();
  await writeFile(join(output,'result.json'),JSON.stringify({commit:process.env.OMH_TEST_COMMIT,installerSha256:process.env.OMH_TEST_PACKAGE_SHA256,platform:process.platform,liveProvider:'gemini',defaultMemoryOnly:true,nativeConsentAndCancel:true,encryptedDiskCheckpoint:true,rendererReloadRestored:true,fullRestartRestored:true,deleteCancelPreserved:true,deleteConfirmed:true,restartAfterDeletionEmpty:true,credentialAbsentFromCheckpoint:true},null,2));
  console.log('PASS: actual installed OpenUI live chat, native consent/cancellation, encrypted storage, full restart and explicit deletion');
 }catch(e){console.error('Acceptance failure category: '+(e?.name==='TimeoutError'?'timeout':e?.name==='AssertionError'?'assertion':'operation'));throw Error('Installed vault acceptance failed at '+stage);}
 finally{
  if(app){try{app.process().kill();await app.close().catch(()=>{});}catch{}}
  if(root)await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:500}).catch(()=>{});
 }
}
main().catch(e=>{console.error(/^Installed vault acceptance failed at [a-z-]+$/.test(e.message)?e.message:'Installed vault acceptance setup failed');process.exitCode=1;});
