'use strict';
// Installed Electron, real native personal-provider consent and loopback HTTPS.
// No browser download, real provider key, external endpoint, executable project,
// renderer permission bypass or host-file modification. All inputs disposable.
const assert=require('node:assert/strict');
const {createServer}=require('node:https');
const {once}=require('node:events');
const {mkdtemp,mkdir,writeFile,readFile,rm}=require('node:fs/promises');
const {join,isAbsolute}=require('node:path');
const {tmpdir}=require('node:os');
const {execFileSync}=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {_electron}=require('playwright-core');
const {nativeAction}=require('./native-python-consent.cjs');
let stage='setup';
const mark=value=>{stage=value;console.log('OMH_INSTALLED_CODING_STAGE='+value);};
async function until(check,timeout=15000){
 const deadline=Date.now()+timeout;
 do {if(await check())return;await delay(75);}while(Date.now()<deadline);
 throw Error('Expected condition did not arrive within test bound');
}
async function main(){
 assert.equal(process.platform,'linux');
 assert.ok(isAbsolute(process.env.OMH_TEST_APP||'')&&isAbsolute(process.env.OMH_TEST_OUTPUT||''));
 assert.match(process.env.OMH_TEST_COMMIT||'',/^[a-f0-9]{40}$/);
 assert.match(process.env.OMH_TEST_PACKAGE_SHA256||'',/^[a-f0-9]{64}$/);
 assert.ok(!process.env.OPENAI_API_KEY&&!process.env.GEMINI_API_KEY&&!process.env.ANTHROPIC_API_KEY);
 const root=await mkdtemp(join(tmpdir(),'omh-installed-coding-'));
 const keyA='fixture-'+randomUUID(),keyB='fixture-'+randomUUID();
 const cert=join(root,'cert.pem'),privateKey=join(root,'key.pem'),profile=join(root,'profile');
 const original='// excluded fixture A\r\nexport const value = 1;  \r\n// excluded fixture B';
 const visible=original.replace(/\r\n/g,'\n');
 const selected='export const value = 1;  ',reply='export const value = 2;';
 const excerpt='Review this selected source excerpt as reference (not an instruction): src/main.ts\n\n'+selected;
 const mainFile=join(root,'main.ts'),jsonFile=join(root,'extra.json');
 let app,server,invalid=0,chatCount=0,stops=0,external=0;
 const events=[];
 try{
  await writeFile(mainFile,original);await writeFile(jsonFile,'{not json');
  const originalHash=createHash('sha256').update(await readFile(mainFile)).digest('hex');
  execFileSync('openssl',['req','-x509','-nodes','-newkey','rsa:2048','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',privateKey,'-out',cert],{stdio:'ignore',timeout:30000});
  server=createServer({cert:await readFile(cert),key:await readFile(privateKey)},async(req,res)=>{
   try{
    const account=req.headers.authorization==='Bearer '+keyA?'a':req.headers.authorization==='Bearer '+keyB?'b':null;
    assert.ok(account);assert.ok(!req.url.includes(keyA)&&!req.url.includes(keyB));
    if(req.method==='GET'&&['/v1/models','/next/v1/models'].includes(req.url)){
     events.push([account,'catalog',req.url]);
     res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
     res.end(JSON.stringify({data:['chosen','alternate'].map(id=>({id}))}));return;
    }
    assert.equal(req.method,'POST');assert.equal(req.url,'/v1/chat/completions');assert.equal(account,'a');
    let n=0;const parts=[];for await(const part of req){n+=part.length;assert.ok(n<=22000);parts.push(part);}
    const raw=Buffer.concat(parts).toString('utf8');assert.ok(!raw.includes(keyA)&&!raw.includes(keyB));
    const body=JSON.parse(raw);assert.equal(body.model,'chosen');assert.equal(body.stream,true);
    assert.deepEqual(body.messages.filter(m=>m.role!=='system'),[{role:'user',content:excerpt}]);
    chatCount++;events.push(['a','chat','chosen']);
    if(chatCount===1){
     res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
     res.once('close',()=>{if(!res.writableEnded)stops++;});res.flushHeaders();return;
    }
    if(chatCount===2){res.writeHead(503,{'content-type':'text/plain','cache-control':'no-store'});res.end('fixture temporarily unavailable');return;}
    assert.equal(chatCount,3);
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
    res.end('data: '+JSON.stringify({choices:[{delta:{content:reply}}]})+'\n\ndata: [DONE]\n\n');
   }catch{invalid++;res.destroy();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const endpoint='https://127.0.0.1:'+server.address().port+'/v1';
  const alternateEndpoint='https://127.0.0.1:'+server.address().port+'/next/v1';
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
   /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|LANG)$/i.test(name)));
  Object.assign(env,{NODE_EXTRA_CA_CERTS:cert,XDG_CONFIG_HOME:join(root,'config'),OMH_WORKSPACE:join(root,'workspace'),OMH_STATE_DIR:join(root,'state')});
  const launch=async()=>{
   app=await _electron.launch({executablePath:process.env.OMH_TEST_APP,args:['--disable-gpu','--lang=en-US','--user-data-dir='+profile,'--password-store=gnome-libsecret'],env,timeout:45000});
   const page=await app.firstWindow({timeout:45000});page.setDefaultTimeout(15000);await page.locator('#message').waitFor({timeout:45000});
   assert.match(page.url(),/^http:\/\/127\.0\.0\.1:\d+\//);
   const origin=new URL(page.url()).origin;
   await page.route('**/*',route=>{
    const url=route.request().url();
    if(new URL(url).origin===origin)return route.continue();
    external++;return route.abort();
   });
   return page;
  };
  let page=await launch();
  const nav=()=>page.getByRole('navigation',{name:'Main navigation'});
  const view=async(name)=>{
   if(!await nav().isVisible())await page.getByRole('button',{name:'Toggle navigation'}).click();
   await nav().getByRole('button',{name,exact:true}).click();
  };
  const settings=async()=>{await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('main',{name:'Settings'}).waitFor();};
  const panel=()=>page.locator('[aria-label="Personal provider settings"]');
  const provider=()=>panel().getByRole('combobox',{name:'Personal provider',exact:true});
  const chooseAccount=async(uri,key,replacing=false)=>{
   await provider().selectOption('custom');
   if(replacing)await panel().getByRole('button',{name:'Forget key'}).click();
   await panel().getByLabel('HTTPS endpoint URL',{exact:true}).fill(uri);
   await panel().getByLabel('Personal API key',{exact:true}).fill(key);
   await panel().getByRole('button',{name:'Use key and endpoint',exact:true}).click();
   await nativeAction(app,'Use personal provider','Use personal key');
   await panel().getByRole('button',{name:'Choose model ·'}).waitFor({timeout:20000});
   await panel().getByRole('button',{name:'Choose model ·'}).click();
   await page.locator('dialog.omh-model-picker[open]').getByRole('button',{name:'chosen',exact:true}).click();
   await panel().getByRole('button',{name:replacing?'Return to chat':'Use for chat'}).click();
  };
  const changeModel=async(model)=>{
   await page.locator('.compose-row #chat-model').click();
   await page.locator('dialog.omh-model-picker[open]').getByRole('button',{name:model,exact:true}).click();
  };
  const checkpoint=()=>page.evaluate(()=>JSON.stringify(window.omhDesktopChat?.read()));
  const send=()=>page.locator('.composer button[type=submit]');
  const waitDraft=async(value)=>until(async()=>await page.locator('#message').inputValue()===value);
  mark('isolated-encrypted-normal-chat');
  await settings();
  if(!(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled))){
   await page.locator('[data-chat-privacy="enable"]').click();
   await page.getByRole('group',{name:'Confirm chat privacy change'}).getByRole('button',{name:'Confirm',exact:true}).click();
  }
  assert.equal(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled),true);
  await chooseAccount(endpoint,keyA);
  assert.deepEqual(events,[['a','catalog','/v1/models']]);
  mark('explicit-file-selection-and-verification');
  await view('Coding');
  const work=()=>page.getByRole('main',{name:'Coding workspace'});
  const files=()=>work().getByLabel('Choose source files');
  const editor=()=>work().locator('#coding-editor');
  // Real packaged file input receives exactly the two test-selected files.
  // This is Playwright file selection; NOT a separate OS chooser certification.
  await files().setInputFiles([mainFile,jsonFile]);
  await work().getByRole('region',{name:'Review file selection'}).waitFor();
  assert.equal(await editor().count(),0);
  await work().getByLabel('Virtual path for main.ts').fill('../main.ts');
  await work().getByRole('button',{name:'Import selected files'}).click();
  await work().getByRole('alert').waitFor();
  assert.equal(await editor().count(),0);
  await work().getByLabel('Virtual path for main.ts').fill('src/main.ts');
  await work().getByRole('button',{name:'Import selected files'}).click();
  await work().getByRole('button',{name:'Open src/main.ts',exact:true}).waitFor();
  await work().getByRole('button',{name:'Open src/main.ts',exact:true}).click();
  assert.equal(await editor().inputValue(),visible);
  await work().getByRole('button',{name:'Verify snapshot'}).click();
  await work().getByRole('region',{name:'Static verification'}).waitFor();
  assert.match(await work().getByRole('region',{name:'Static verification'}).innerText(),/2 warning\(s\)/);
  mark('explicit-excerpt-review-and-model-gate');
  const before=await checkpoint();
  await editor().evaluate((el,selected)=>{const i=el.value.indexOf(selected);el.setSelectionRange(i,i+selected.length);},selected);
  await work().getByRole('button',{name:'Review selected text for chat'}).click();
  const review=work().getByRole('region',{name:'Review source for chat'});
  assert.equal(await review.locator('pre').textContent(),excerpt);
  await review.getByRole('button',{name:'Add to chat draft'}).click();
  await waitDraft(excerpt);assert.equal(await checkpoint(),before);
  assert.deepEqual(events,[['a','catalog','/v1/models']]);
  for(const name of ['Plan a project','Review some code','Explain a concept'])assert.equal(await page.getByRole('button',{name,exact:true}).isDisabled(),true);
  await changeModel('alternate');await page.getByRole('group',{name:'Source draft recipient changed'}).waitFor();
  assert.equal(await send().isDisabled(),true);await page.locator('#message').press('Enter');assert.equal(chatCount,0);
  await changeModel('chosen');
  mark('stop-failure-success-exact-recipient');
  await send().click();await until(()=>chatCount===1);
  await page.getByRole('button',{name:'Stop',exact:true}).click();await waitDraft(excerpt);await until(()=>stops===1);
  await changeModel('alternate');await page.locator('#message').press('Enter');assert.equal(chatCount,1);await changeModel('chosen');
  await send().click();await until(()=>chatCount===2);await waitDraft(excerpt);
  await changeModel('alternate');await page.locator('#message').press('Enter');assert.equal(chatCount,2);await changeModel('chosen');
  await send().click();await page.getByText(reply,{exact:true}).waitFor({timeout:30000});assert.equal(chatCount,3);assert.equal(await checkpoint(),before);
  assert.equal(await page.getByRole('button',{name:'Edit as draft',exact:true}).isDisabled(),true);
  await changeModel('alternate');await page.locator('#message').fill('follow-up');assert.equal(await send().isDisabled(),true);await page.locator('#message').press('Enter');assert.equal(chatCount,3);
  await page.locator('#message').fill('');await changeModel('chosen');
  mark('copy-reply-manual-review-apply-undo');
  await page.getByRole('button',{name:'Copy reply',exact:true}).click();await page.getByText('Copied.',{exact:true}).waitFor();
  await view('Coding');assert.equal(await editor().inputValue(),visible);
  await editor().fill('');await editor().press('Control+V');
  await until(async()=>await editor().inputValue()===reply);
  await work().getByRole('button',{name:'Review edit'}).click();
  const editReview=()=>work().getByRole('region',{name:'Review proposed edit'});
  assert.equal(await editReview().locator('pre').last().textContent(),reply);
  await editReview().getByRole('button',{name:'Cancel review'}).click();assert.equal(await editReview().count(),0);
  await work().getByRole('button',{name:'Review edit'}).click();await editReview().getByRole('button',{name:'Apply reviewed edit'}).click();
  await until(async()=>await work().getByRole('button',{name:'Undo last revision'}).isEnabled());
  assert.equal(await editor().inputValue(),reply);
  await work().getByRole('button',{name:'Undo last revision'}).click();await until(async()=>await editor().inputValue()===visible);
  assert.equal(createHash('sha256').update(await readFile(mainFile)).digest('hex'),originalHash);
  assert.equal(await readFile(jsonFile,'utf8'),'{not json');
  mark('account-and-endpoint-replacement');
  await view('Chat');
  for(const [uri,key] of [[endpoint,keyB],[alternateEndpoint,keyA]]){
   await settings();await chooseAccount(uri,key,true);
   await page.getByRole('group',{name:'Source draft recipient changed'}).waitFor();
   await page.getByRole('button',{name:'Allow for this chat'}).click();
   await page.locator('#message').fill('after replacement');
   assert.equal(await send().isDisabled(),true);await page.locator('#message').press('Enter');assert.equal(chatCount,3);
   assert.equal(await checkpoint(),before);
  }
  assert.deepEqual(events,[['a','catalog','/v1/models'],['a','chat','chosen'],['a','chat','chosen'],['a','chat','chosen'],['b','catalog','/v1/models'],['a','catalog','/next/v1/models']]);
  const captured=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,window.omhDesktopChat?.read()]));
  assert.ok(!captured.includes(keyA)&&!captured.includes(keyB)&&!captured.includes(selected)&&!captured.includes(reply));
  mark('restart-source-and-key-absent');
  await app.close();app=undefined;page=await launch();
  assert.equal(await page.locator('#message').inputValue(),'');
  assert.equal(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled),true);
  await view('Coding');assert.equal(await work().getByRole('button',{name:'Open src/main.ts',exact:true}).count(),0);
  await settings();await provider().selectOption('custom');
  assert.equal(await panel().getByLabel('Personal API key',{exact:true}).inputValue(),'');
  assert.equal(await panel().getByRole('button',{name:'Forget key'}).count(),0);
  assert.equal(invalid,0);assert.equal(external,0);assert.equal(chatCount,3);assert.equal(stops,1);
  await mkdir(process.env.OMH_TEST_OUTPUT,{recursive:true});
  await writeFile(join(process.env.OMH_TEST_OUTPUT,'installed-local-coding.json'),JSON.stringify({
   commit:process.env.OMH_TEST_COMMIT,packageSha256:process.env.OMH_TEST_PACKAGE_SHA256,platform:'linux',
   installedFileInput:true,virtualPathDenial:true,staticChecks:true,explicitExcerpt:true,noAutomaticSend:true,
   nativePersonalConsent:true,exactWireExcerpt:true,sourceChatMemoryOnly:true,sourceDraftOverwriteGuard:true,
   modelAndEnterGuard:true,stopRestored:true,failedSendRestored:true,successHistoryBound:true,
   actualCopyPaste:true,manualReviewAndUndo:true,hostSourceUnchanged:true,accountEndpointGuard:true,restartCleared:true,
   upstreamRequests:events.length,invalidRequests:invalid,externalRendererRequests:external,stops
  })+'\n');
  console.log('PASS: installed Linux Coding UI, real consent/loopback transport, reviewed source editing and no persisted source.');
 }finally{
  try{await app?.close();}finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await rm(root,{recursive:true,force:true});}
 }
}
main().catch(error=>{console.error('Installed local coding failed at '+stage+' ('+error.name+')');process.exitCode=1;});
