'use strict';
// Real mounted application and disposable, synthetic source selection.
// This is installed file-input automation, not native Cocoa chooser or
// personal-provider consent coverage. No source is sent to any model.
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {mkdtemp,mkdir,writeFile,readFile,rm}=require('node:fs/promises');
const {join,isAbsolute}=require('node:path');
const {tmpdir}=require('node:os');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {_electron}=require('playwright-core');
const {model}=require('./installed-chat-fixture.cjs');
let stage='setup';
const mark=value=>{stage=value;console.log('OMH_MAC_CODING_STAGE='+value);};
const digest=value=>createHash('sha256').update(value).digest('hex');
async function until(check,timeout=15000){
 const deadline=Date.now()+timeout;
 do {if(await check())return;await delay(75);}while(Date.now()<deadline);
 throw Error('Expected condition did not arrive within test bound');
}
async function main(){
 assert.equal(process.platform,'darwin');
 assert.ok(isAbsolute(process.env.OMH_TEST_APP||'')&&isAbsolute(process.env.OMH_TEST_OUTPUT||''));
 assert.match(process.env.OMH_TEST_COMMIT||'',/^[a-f0-9]{40}$/);
 assert.match(process.env.OMH_TEST_PACKAGE_SHA256||'',/^[a-f0-9]{64}$/);
 assert.ok(!process.env.OPENAI_API_KEY&&!process.env.GEMINI_API_KEY&&!process.env.ANTHROPIC_API_KEY);
 const root=await mkdtemp(join(tmpdir(),'omh-mac-coding-'));
 const original='// excluded fixture A\r\nexport const value = 1;  \r\n// excluded fixture B';
 const visible=original.replace(/\r\n/g,'\n');
 const selected='export const value = 1;  ',proposal='export const value = 2;';
 const mainFile=join(root,'main.ts'),invalidJSON=join(root,'extra.json');
 const expectedHash=digest(original),expectedProposalHash=digest(proposal);
 let app,canary,chatRequests=0,externalRequests=0,upstreamRequests=0;
 try{
  await writeFile(mainFile,original);await writeFile(invalidJSON,'{not json');
  assert.equal(digest(await readFile(mainFile)),expectedHash);
  // Same fixed loopback route/model as installed-chat-fixture.cjs. This
  // canary never accepts a request or emits model output; any request fails.
  canary=createServer((req,res)=>{upstreamRequests++;res.writeHead(503);res.end();});
  canary.listen(11434,'127.0.0.1');
  await once(canary,'listening');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(HOME|PATH|TMPDIR|LANG)$/i.test(k)));
  Object.assign(env,{XDG_CONFIG_HOME:join(root,'config'),OMH_WORKSPACE:join(root,'workspace'),OMH_STATE_DIR:join(root,'state'),OMH_OLLAMA_MODEL:model});
  const profile=join(root,'profile');
  const launch=async()=>{
   app=await _electron.launch({executablePath:process.env.OMH_TEST_APP,args:['--disable-gpu','--lang=en-US','--user-data-dir='+profile],env,timeout:45000});
   const page=await app.firstWindow({timeout:45000});
   page.setDefaultTimeout(15000);
   await page.locator('#message').waitFor({timeout:45000});
   assert.match(page.url(),/^http:\/\/127\.0\.0\.1:\d+\//);
   const origin=new URL(page.url()).origin;
   // The observed window remains real. Only deny unintended renderer
   // egress, never forge a provider reply or bypass a native approval.
   await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin){externalRequests++;return route.abort();}
    if(request.method()==='POST'&&url.pathname==='/api/chat'){chatRequests++;return route.abort();}
    return route.continue();
   });
   return page;
  };
  let page=await launch();
  const nav=()=>page.getByRole('navigation',{name:'Main navigation'});
  const view=async(name)=>{
   if(!await nav().isVisible())await page.getByRole('button',{name:'Toggle navigation'}).click();
   await nav().getByRole('button',{name,exact:true}).click();
  };
  const settings=async()=>{
   await page.getByRole('button',{name:'Settings',exact:true}).click();
   await page.getByRole('main',{name:'Settings'}).waitFor();
  };
  const work=()=>page.getByRole('main',{name:'Coding workspace'});
  const input=()=>work().getByLabel('Choose source files',{exact:true});
  const editor=()=>work().locator('#coding-editor');
  const review=()=>work().getByRole('region',{name:'Review proposed edit'});
  const fileButton=()=>work().getByRole('button',{name:'Open src/main.ts',exact:true});
  const readCheckpoint=()=>page.evaluate(()=>JSON.stringify(window.omhDesktopChat.read()));
  const requireLocalOnly=async()=>{
   // Chat and Coding are alternate mounted views. When Coding is visible,
   // the Chat textarea is unmounted: use the real checkpoint and explicitly
   // return to Chat at the navigation boundary to inspect the live draft.
   if(await page.locator('#message').count())assert.equal(await page.locator('#message').inputValue(),'');
   assert.equal(await page.evaluate(()=>window.omhDesktopChat.read()?.draft), '');
   assert.equal(chatRequests,0);assert.equal(externalRequests,0);assert.equal(upstreamRequests,0);
  };
  mark('privacy-and-managed-fixture-selection');
  await settings();
  if(!(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled))){
   await page.locator('[data-chat-privacy="enable"]').click();
   await page.getByRole('group',{name:'Confirm chat privacy change'}).getByRole('button',{name:'Confirm',exact:true}).click();
   await page.waitForFunction(()=>window.omhDesktopChat.privacy().enabled===true);
  }
  assert.equal(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled),true);
  await page.getByRole('button',{name:'Done',exact:true}).click();
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('#chat-provider option')).some(o=>o.value==='ollama'&&!o.disabled));
  await page.locator('#chat-provider').selectOption('ollama');
  assert.equal(await page.locator('#chat-model [aria-label="Active model"]').innerText(),model);
  await page.waitForFunction(()=>window.omhDesktopChat.read()?.providerId==='ollama'&&window.omhDesktopChat.read()?.draft==='');
  const before=await readCheckpoint();
  await requireLocalOnly();
  mark('mounted-file-selection-with-cancel-and-safe-virtual-path');
  await view('Coding');
  await work().waitFor();
  await input().setInputFiles([mainFile,invalidJSON]);
  await work().getByRole('region',{name:'Review file selection'}).waitFor();
  assert.equal(await editor().count(),0);
  await work().getByRole('button',{name:'Cancel import'}).click();
  await work().getByRole('region',{name:'Review file selection'}).waitFor({state:'detached'});
  assert.equal(await editor().count(),0);
  const importSelected=async({rejectPath=false}={})=>{
   await input().setInputFiles([mainFile,invalidJSON]);
   await work().getByRole('region',{name:'Review file selection'}).waitFor();
   if(rejectPath){
    await work().getByLabel('Virtual path for main.ts').fill('../main.ts');
    await work().getByRole('button',{name:'Import selected files'}).click();
    await work().getByRole('alert').waitFor();
    assert.equal(await editor().count(),0);
   }
   await work().getByLabel('Virtual path for main.ts').fill('src/main.ts');
   await work().getByRole('button',{name:'Import selected files'}).click();
   await fileButton().waitFor();
   await fileButton().click();
   await until(async()=>await editor().inputValue()===visible);
   assert.match(await work().locator('.coding-edit .coding-hash').innerText(),new RegExp(expectedHash));
  };
  await importSelected({rejectPath:true});
  mark('static-check-and-source-sharing-denial');
  await work().getByRole('button',{name:'Verify snapshot'}).click();
  const check=work().getByRole('region',{name:'Static verification'});
  await check.waitFor();
  const result=await check.innerText();
  assert.match(result,/2 files/);
  assert.match(result,/2 warning\(s\)/);
  assert.match(result,/extra\.json: invalid JSON/);
  assert.match(result,/src\/main\.ts: trailing whitespace/);
  const stageSource=work().getByRole('button',{name:'Review selected text for chat'});
  await editor().evaluate((el,content)=>{
   const index=el.value.indexOf(content);
   if(index<0)throw Error('Missing synthetic selection');
   el.setSelectionRange(index,index+content.length);
  },selected);
  assert.equal(await stageSource.isDisabled(),true,'Managed route must not stage source without personal recipient');
  assert.equal(await work().getByRole('region',{name:'Review source for chat'}).count(),0);
  await requireLocalOnly();
  await view('Chat');
  await page.locator('#message').waitFor();
  assert.equal(await page.locator('#message').inputValue(),'');
  await view('Coding');
  assert.equal(await editor().inputValue(),visible);
  mark('manual-edit-review-cancel-apply-undo');
  await editor().fill(proposal);
  await work().getByRole('button',{name:'Review edit'}).click();
  await review().waitFor();
  assert.ok((await review().locator('pre').first().textContent()).includes(selected));
  assert.equal(await review().locator('pre').last().textContent(),proposal);
  assert.match(await review().locator('.coding-hash').innerText(),new RegExp(expectedHash));
  assert.match(await review().locator('.coding-hash').innerText(),new RegExp(expectedProposalHash));
  await review().getByRole('button',{name:'Cancel review'}).click();
  await review().waitFor({state:'detached'});
  assert.equal(await editor().inputValue(),proposal);
  assert.match(await work().locator('.coding-edit .coding-hash').innerText(),new RegExp(expectedHash));
  await work().getByRole('button',{name:'Review edit'}).click();
  await review().getByRole('button',{name:'Apply reviewed edit'}).click();
  const undo=work().getByRole('button',{name:'Undo last revision'});
  await until(async()=>await undo.isEnabled());
  assert.equal(await editor().inputValue(),proposal);
  assert.match(await work().locator('.coding-edit .coding-hash').innerText(),new RegExp(expectedProposalHash));
  await undo.click();
  await until(async()=>await editor().inputValue()===visible);
  assert.match(await work().locator('.coding-edit .coding-hash').innerText(),new RegExp(expectedHash));
  assert.equal(digest(await readFile(mainFile)),expectedHash);
  assert.equal(await readFile(invalidJSON,'utf8'),'{not json');
  assert.equal(await readCheckpoint(),before);
  mark('clear-cancel-and-restart');
  await work().getByRole('button',{name:'Clear snapshot'}).click();
  await work().getByRole('button',{name:'Keep snapshot'}).click();
  await fileButton().waitFor();
  await work().getByRole('button',{name:'Clear snapshot'}).click();
  await work().getByRole('button',{name:'Confirm clear'}).click();
  await fileButton().waitFor({state:'detached'});
  assert.equal(await editor().count(),0);
  await importSelected();
  const stored=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,window.omhDesktopChat.read()]));
  assert.ok(!stored.includes(selected)&&!stored.includes(proposal));
  await requireLocalOnly();
  await app.close();app=undefined;
  page=await launch();
  assert.equal(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled),true);
  await page.locator('#message').waitFor();
  assert.equal(await page.locator('#message').inputValue(),'');
  await view('Coding');
  assert.equal(await fileButton().count(),0);
  assert.equal(await editor().count(),0);
  assert.equal(digest(await readFile(mainFile)),expectedHash);
  assert.equal(await readFile(invalidJSON,'utf8'),'{not json');
  await requireLocalOnly();
  await mkdir(process.env.OMH_TEST_OUTPUT,{recursive:true});
  await writeFile(join(process.env.OMH_TEST_OUTPUT,'macos-installed-coding.json'),JSON.stringify({
   platform:process.platform,commitSha:process.env.OMH_TEST_COMMIT,packageSha256:process.env.OMH_TEST_PACKAGE_SHA256,
   installedFileInput:true,selectionCancel:true,unsafeVirtualPathDenied:true,snapshotHashVerified:true,staticChecks:true,
   managedSourceStageDenied:true,reviewCancel:true,manualApplyAndUndo:true,hostSourceUnchanged:true,
   checkpointUnchanged:true,encryptedSavingStayedEnabled:true,clearConfirmed:true,sessionRestartCleared:true,
   actualNativeCocoaChooser:false,nativePersonalConsent:false,personalSourceRequest:false,
   rendererChatRequests:chatRequests,externalRendererRequests:externalRequests,upstreamRequests,
  })+'\n');
  console.log('PASS: mounted Apple Silicon local Coding editor, source-selection denial, review/undo, isolation and restart. UNTESTED: native Cocoa dialog and personal source-provider request.');
 }finally{
  try{await app?.close();}finally{
   if(canary?.listening){const closed=once(canary,'close');canary.close();canary.closeAllConnections();await closed;}
   await rm(root,{recursive:true,force:true});
  }
 }
}
main().catch(error=>{console.error('Installed Mac coding failed at '+stage+' ('+error.name+')');process.exitCode=1;});
