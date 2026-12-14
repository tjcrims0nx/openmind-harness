'use strict';
// Native navigation smoke. Uses the installed Electron executable and one
// disposable profile. Does not prompt for credentials or use a model provider.
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { isAbsolute, join } = require('node:path');
const { tmpdir } = require('node:os');
const { _electron } = require('playwright-core');
const workbench = ['Workspace','Agents','Tasks','Memory','Workflows','Plugins','Logs','Schedules','Skills'];
const exe = process.env.OMH_TEST_APP;
const out = process.env.OMH_TEST_OUTPUT;
const commit = process.env.OMH_TEST_COMMIT;
const sha = process.env.OMH_TEST_PACKAGE_SHA256;
let stage = 'verification-input';
let app;
let root;
function mark(name) { stage = name; console.log('OMH_INSTALLED_NAV_STAGE=' + name); }

async function main() {
  assert.ok(exe && isAbsolute(exe) && out && isAbsolute(out));
  assert.match(commit || '', /^[0-9a-f]{40}$/);
  assert.match(sha || '', /^[0-9a-f]{64}$/);
  root = await mkdtemp(join(tmpdir(),'omh-installed-nav-'));
  const cfg=join(root,'config');
  await mkdir(cfg,{recursive:true});
  const inherit = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(HOME|PATH|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(name)));
  mark('native-launch');
  app = await _electron.launch({
    executablePath:exe,
    args:['--disable-gpu','--user-data-dir='+join(root,'profile')],
    env:{...inherit,XDG_CONFIG_HOME:cfg,OMH_WORKSPACE:join(root,'workspace'),OMH_STATE_DIR:join(root,'state')},
    timeout:45000
  });
  const page = await app.firstWindow({timeout:45000});
  await page.getByRole('heading',{name:'Chat',exact:true}).waitFor({state:'visible',timeout:45000});
  assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\//);
  const disconnectedRequests = [];
  page.on('request',r=>{
    const url=new URL(r.url());
    if(['http:','https:'].includes(url.protocol)&&(url.hostname!=='127.0.0.1'||(url.pathname==='/api/chat'&&r.method()!=='GET'))) disconnectedRequests.push(true);
  });
  const nav = page.getByRole('navigation',{name:'Main navigation'});
  const main = page.getByRole('main');
  const btn = (name, scope = page) => scope.getByRole('button',{name,exact:true});
  const heading = (name,scope = main) => scope.getByRole('heading',{name,exact:true,level:1}).waitFor({state:'visible'});
  const region = (name,scope = main) => scope.getByRole('region',{name,exact:true});
  const expand = btn('Add photos or files');
  const menu = page.getByRole('group',{name:'Add attachments',exact:true});
  const composer = page.locator('#message');
  await composer.fill('Synthetic draft stays local.');
  mark('attach-menu-and-picker');
  await expand.click();
  for (const label of ['Camera','Photos','Files']) await btn(label,menu).waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.equal(await expand.getAttribute('aria-expanded'),'false');
  await expand.click();
  const chooser = page.waitForEvent('filechooser');
  await btn('Files',menu).click();
  await (await chooser).setFiles({name:'navigation-only.txt',mimeType:'text/plain', buffer:Buffer.from('Synthetic, local-only file.\n')});
  const remove = btn('Remove navigation-only.txt');
  await remove.waitFor({state:'visible'});
  await remove.click();
  await remove.waitFor({state:'detached'});
  assert.equal(await composer.inputValue(),'Synthetic draft stays local.');

  mark('settings-cancel-keeps-state');
  await btn('Settings').click();
  await heading('Settings');
  const privacy = region('Chat privacy');
  await btn('Enable encrypted saving',privacy).click();
  const confirm = privacy.getByRole('group',{name:'Confirm chat privacy change'});
  await confirm.waitFor({state:'visible'});
  await btn('Cancel',confirm).click();
  await confirm.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.omhDesktopChat.privacy().enabled),false);

  mark('settings-to-workspace-and-local-csv');
  await btn('Open Workspace',main).click();
  await heading('Workspace');
  await region('Task status summary').waitFor({state:'visible'});
  const csv = region('Data analysis');
  await csv.getByLabel('CSV data',{exact:true}).fill('Day,Count\nMonday,8\nTuesday,19\nWednesday,27\n');
  const stat = page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/analysis');
  await btn('Analyze CSV',csv).click();
  const response = await stat;
  assert.equal(response.status(),200);
  await csv.getByText('3 rows · 2 columns',{exact:true}).waitFor({state:'visible'});
  const count = csv.getByRole('table',{name:'Column statistics'}).getByRole('row').filter({hasText:'Count'});
  assert.deepEqual((await count.getByRole('cell').allTextContents()).slice(-3),['8','18','27']);

  mark('settings-to-plugins');
  await btn('Settings').click();
  await heading('Settings');
  await btn('Open MCP in Plugins',main).click();
  await heading('Plugins');

  for (const name of workbench) {
    mark('sidebar-'+name.toLowerCase());
    await btn(name,nav).click();
    await heading(name);
    const records = region(name+' records');
    await records.waitFor({state:'visible'});
    await page.waitForFunction(() => {
      const button = document.querySelector('.runtime-refresh');
      return !!button && !button.disabled;
    });
    const refreshed = page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/state');
    await btn('↻ Refresh',main).click();
    assert.equal((await refreshed).status(),200);
    await records.waitFor({state:'visible'});
    assert.equal(await main.getByText('Runtime unavailable',{exact:true}).count(),0);
  }

  mark('return-to-chat');
  await btn('Chat',nav).click();
  await heading('Chat');
  assert.equal(await composer.inputValue(),'Synthetic draft stays local.');
  assert.equal(await page.getByRole('log',{name:'Conversation'}).locator('.message').count(),0);
  assert.equal(await composer.isVisible(),true);

  mark('native-window-narrow-drawer');
  await (await app.browserWindow(page)).evaluate(window=>window.setContentSize(500,770));
  await page.waitForFunction(()=>window.innerWidth<=520);
  const toggle = btn('Toggle navigation');
  await toggle.waitFor({state:'visible'});
  await nav.waitFor({state:'hidden'});
  await toggle.click();
  await nav.waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  await nav.waitFor({state:'hidden'});
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await toggle.click();
  await btn('Logs',nav).click();
  await heading('Logs');
  await nav.waitFor({state:'hidden'});
  await toggle.click();
  await btn('Chat',nav).click();
  await heading('Chat');
  assert.equal(await composer.inputValue(),'Synthetic draft stays local.');
  mark('new-chat-clears-only-synthetic-draft');
  await btn('+ New',main).click();
  await page.waitForFunction(()=>document.querySelector('#message')?.value==='');
  assert.equal(await page.getByRole('log',{name:'Conversation'}).locator('.message').count(),0);
  assert.equal(disconnectedRequests.length,0,'Offline verification initiated an external or model request');

  await mkdir(out,{recursive:true});
  await writeFile(join(out,'installed-navigation.json'),JSON.stringify({commit,installerSha256:sha,platform:process.platform,
    realInstalledElectron:true,settingsShortcuts:true,privacyCancel:true,attachmentMenuEscapeAndFileRemoval:true,
    localCsv:{rows:3,columns:2},runtimeViewsRefreshed:workbench,chatDraftRetained:true,nativeNarrowDrawer:true,newChatClearedSyntheticDraft:true,providerUsed:false},null,2));
  console.log('PASS: installed native navigation, settings, CSV, attachment controls, and chat return on '+process.platform);
}

main().catch(()=>{console.error('Installed navigation smoke failed at '+stage);process.exitCode=1;}).finally(async()=>{
  if(app)await app.close();
  if(root)await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:150});
});
