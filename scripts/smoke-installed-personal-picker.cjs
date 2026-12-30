'use strict';
// Real installed Electron + real local HTTPS fixture, never a production provider.
// The temporary certificate is trusted only by this isolated app process. No OS trust changes.
const assert=require('node:assert/strict');
const {createServer}=require('node:https');
const {once}=require('node:events');
const {mkdtemp,readFile,mkdir,writeFile,rm}=require('node:fs/promises');
const {join,isAbsolute}=require('node:path');
const {tmpdir}=require('node:os');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {_electron}=require('playwright-core');
const {nativeAction}=require('./native-python-consent.cjs');
let stage='setup'; const mark=x=>{stage=x;console.log('OMH_INSTALLED_PERSONAL_STAGE='+x);};
async function main(){
 assert.ok(['linux','win32'].includes(process.platform),'Native personal consent driver is not yet proven on this OS');
 assert.ok(isAbsolute(process.env.OMH_TEST_APP||''));
 assert.ok(isAbsolute(process.env.OMH_TEST_OUTPUT||''));
 assert.match(process.env.OMH_TEST_COMMIT||'',/^[a-f0-9]{40}$/);
 assert.match(process.env.OMH_TEST_PACKAGE_SHA256||'',/^[a-f0-9]{64}$/);
 assert.ok(!process.env.OPENAI_API_KEY&&!process.env.GEMINI_API_KEY&&!process.env.ANTHROPIC_API_KEY);
 const root=await mkdtemp(join(tmpdir(),'omh-installed-personal-'));
 let app,server; const events=[]; let invalid=0;
 const keyA='fixture-'+randomUUID(),keyB='fixture-'+randomUUID(), modelsA=['first','chosen'],modelsB=['second-only'];
 const cert=join(root,'cert.pem'),privateKey=join(root,'key.pem'),profile=join(root,'profile');
 try{
  execFileSync('openssl',['req','-x509','-nodes','-newkey','rsa:2048','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',privateKey,'-out',cert],{stdio:'ignore',timeout:30000});
  server=createServer({key:await readFile(privateKey),cert:await readFile(cert)},async(req,res)=>{
   try{
    const account=req.headers.authorization==='Bearer '+keyA?'a':req.headers.authorization==='Bearer '+keyB?'b':null;
    assert.ok(account,'Only synthetic account keys are accepted');
    assert.ok(!req.url.includes(keyA)&&!req.url.includes(keyB));
    if(req.method==='GET'&&req.url==='/v1/models'){
     events.push([account,'catalog']);
     res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
     res.end(JSON.stringify({data:(account==='a'?modelsA:modelsB).map(id=>({id}))})); return;
    }
    assert.equal(req.method,'POST');assert.equal(req.url,'/v1/chat/completions');
    let text='';for await(const chunk of req){text+=chunk;assert.ok(text.length<=22000);}
    assert.ok(!text.includes(keyA)&&!text.includes(keyB));
    const body=JSON.parse(text); assert.equal(account,'a');assert.equal(body.model,'chosen');
    assert.equal(body.messages.at(-1).content,'Fixture personal chat');assert.equal(body.stream,true);
    events.push([account,'chat',body.model]);
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
    res.end('data: '+JSON.stringify({choices:[{delta:{content:'Local HTTPS fixture acknowledged'}}]})+'\n\ndata: [DONE]\n\n');
   }catch{invalid++;res.destroy();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const endpoint='https://127.0.0.1:'+server.address().port+'/v1';
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
    /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(name)));
  Object.assign(env,{NODE_EXTRA_CA_CERTS:cert,XDG_CONFIG_HOME:join(root,'config'),OMH_WORKSPACE:join(root,'workspace'),OMH_STATE_DIR:join(root,'state')});
  const launch=async()=>{
   app=await _electron.launch({executablePath:process.env.OMH_TEST_APP,args:['--disable-gpu','--lang=en-US','--user-data-dir='+profile,...(process.platform==='linux'?['--password-store=gnome-libsecret']:[])],env,timeout:45000});
   const p=await app.firstWindow({timeout:45000});await p.locator('#message').waitFor({timeout:45000});
   assert.match(p.url(),/^http:\/\/127\.0\.0\.1:\d+\//);return p;
  };
  let page=await launch();
  const settings=async()=>{await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('main',{name:'Settings'}).waitFor();};
  const panel=()=>page.locator('[aria-label="Personal provider settings"]');
  // A wrapping label also contains the option text. Select the exact accessible combobox name.
  const provider=()=>panel().getByRole('combobox',{name:'Personal provider',exact:true});
  const url=()=>panel().getByLabel('HTTPS endpoint URL',{exact:true});
  const key=()=>panel().getByLabel('Personal API key',{exact:true});
  const connect=()=>panel().getByRole('button',{name:'Use key and endpoint',exact:true});
  const model=()=>panel().getByLabel('Model ID',{exact:true});
  const picker=()=>page.locator('dialog.omh-model-picker[open]');
  await settings();
  mark('cancel-before-network');
  mark('cancel-select-provider');
  await provider().selectOption('custom');assert.equal(await provider().inputValue(),'custom');
  mark('cancel-key-uri-reset');
  await key().fill(keyB);await url().fill(endpoint);
  assert.equal(await key().inputValue(),'','Changed URI must clear a previously typed key');
  mark('cancel-request-native-consent');
  await key().fill(keyA);assert.deepEqual(events,[]);assert.equal(invalid,0);await connect().click();
  mark('cancel-native-dialog');await nativeAction(app,'Use personal provider','Cancel');
  mark('cancel-not-saved');
  await panel().getByText('Connection not saved. Confirm the approved URL and re-enter your key.',{exact:true}).waitFor();
  assert.equal(await key().inputValue(),'');
  assert.deepEqual(events,[]);assert.equal(invalid,0);
  mark('approve-real-https-catalog');
  await key().fill(keyA);await connect().click();mark('approve-native-dialog');await nativeAction(app,'Use personal provider','Use personal key');
  mark('approve-catalog-arrives');
  await panel().getByRole('button',{name:'Choose model ·'}).waitFor({timeout:20000});assert.deepEqual(events,[['a','catalog']]);
  await panel().getByRole('button',{name:'Choose model ·'}).click();
  await picker().getByRole('button',{name:'Favorite model',exact:true}).last().click();
  assert.match(await picker().locator('.model-option').first().innerText(),/chosen/);
  await picker().getByLabel('Filter models').fill('missing');await picker().getByText('No matching models.').waitFor();
  await page.keyboard.press('Escape');await picker().waitFor({state:'detached'});
  assert.equal(await model().inputValue(),'');
  await panel().getByRole('button',{name:'Choose model ·'}).click();
  await picker().getByRole('button',{name:'chosen',exact:true}).click();
  assert.equal(await model().inputValue(),'chosen');
  await panel().getByRole('button',{name:'Save profile for this session'}).click();
  await panel().getByRole('button',{name:'Use for chat'}).click();
  mark('composer-preferences-send-and-edit');
  const trigger=page.locator('.compose-row #chat-model'),active=trigger.getByLabel('Active model');
  await page.locator('#message').fill('Fixture personal chat');
  const draftBox=await page.locator('#message').boundingBox(),modelBox=await trigger.boundingBox();
  assert.ok(modelBox.y>=draftBox.y+draftBox.height);
  for(const choice of ['first','chosen']){
   await trigger.click();assert.equal(await picker().locator('.model-star').first().getAttribute('aria-pressed'),'true');
   assert.match(await picker().locator('.model-option').first().innerText(),/Recent/);
   await picker().getByRole('button',{name:choice,exact:true}).click();
   assert.equal(await active.innerText(),choice);assert.equal(await page.locator('#message').inputValue(),'Fixture personal chat');
  }
  assert.deepEqual(events,[['a','catalog']],'Picker changes must not send a request');
  await page.locator('.composer button[type=submit]').click();
  await page.getByText('Local HTTPS fixture acknowledged',{exact:true}).waitFor({timeout:30000});
  await page.getByRole('button',{name:'Copy reply',exact:true}).waitFor();
  assert.equal(await page.locator('.reply-copy-footer button').count(),1);
  assert.deepEqual(events,[['a','catalog'],['a','chat','chosen']]);
  await page.getByRole('button',{name:'Edit as draft',exact:true}).click();
  assert.equal(await page.locator('#message').inputValue(),'Fixture personal chat');
  assert.equal(await page.getByRole('button',{name:'Edit as draft',exact:true}).isDisabled(),true);
  mark('same-uri-key-replacement');
  await settings();await provider().selectOption('custom');await panel().getByRole('button',{name:'Forget key'}).click();
  await key().waitFor();
  await panel().getByText('Saved profiles · this session').click();
  await panel().getByRole('button',{name:'Custom endpoint · '+endpoint,exact:true}).click();assert.equal(await url().inputValue(),endpoint);
  assert.equal(await key().inputValue(),'');
  await key().fill(keyB);await connect().click();mark('replacement-native-dialog');await nativeAction(app,'Use personal provider','Use personal key');
  mark('replacement-catalog-arrives');
  await panel().getByRole('button',{name:'Choose model ·'}).waitFor({timeout:20000});
  await panel().getByRole('button',{name:'Choose model ·'}).click();
  assert.equal(await picker().getByRole('button',{name:'chosen',exact:true}).count(),0);
  assert.equal(await picker().locator('.model-star').getAttribute('aria-pressed'),'false');
  assert.equal(await picker().getByText('Recent',{exact:true}).count(),0);
  await picker().getByRole('button',{name:'second-only',exact:true}).click();
  await panel().getByRole('button',{name:'Return to chat'}).click();
  await page.getByRole('group',{name:'Review chat recipient'}).waitFor();
  assert.equal(await page.locator('.composer button[type=submit]').isDisabled(),true);
  assert.equal(await page.locator('#message').inputValue(),'Fixture personal chat');
  await page.getByRole('button',{name:'Allow for this chat'}).click();
  assert.equal(await page.locator('.composer button[type=submit]').isEnabled(),true);
  assert.deepEqual(events,[['a','catalog'],['a','chat','chosen'],['b','catalog']]);
  const local=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,window.omhDesktopChat?.read(),document.body.innerText]));
  assert.ok(!local.includes(keyA)&&!local.includes(keyB));
  mark('restart-no-key-reuse');
  await app.close();app=undefined;page=await launch();await settings();await provider().selectOption('custom');
  assert.equal(await key().inputValue(),'');assert.equal(await panel().getByRole('button',{name:'Forget key'}).count(),0);
  assert.equal(invalid,0);assert.deepEqual(events,[['a','catalog'],['a','chat','chosen'],['b','catalog']]);
  await mkdir(process.env.OMH_TEST_OUTPUT,{recursive:true});
  await writeFile(join(process.env.OMH_TEST_OUTPUT,'installed-personal-picker.json'),JSON.stringify({
   commit:process.env.OMH_TEST_COMMIT,packageSha256:process.env.OMH_TEST_PACKAGE_SHA256,platform:process.platform,
   realNativeConsentCancel:true,realNativeConsentApprove:true,realHttpsCatalogAndChat:true,exactProviderKeyUri:true,
   bottomPicker:true,filterFavoritesRecents:true,draftPreserved:true,editAsDraftWithoutSend:true,copyOnly:true,
   sameUriKeyReplacement:true,recipientReview:true,restartNoKeyReuse:true,upstreamRequests:3,invalidRequests:0
  })+'\n');
  console.log('PASS: actual installed personal HTTPS picker, account isolation and native consent.');
 }finally{
  try{await app?.close();}finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await rm(root,{recursive:true,force:true});}
 }
}
main().catch(error=>{console.error('Installed personal picker failed at '+stage+' ('+error.name+')');process.exitCode=1;});
