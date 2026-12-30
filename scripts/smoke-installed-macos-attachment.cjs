'use strict';
// This exercises the real mounted app's file input and attachment bytes.
// It does not drive an OS dialog or claim native Cocoa picker verification.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { isAbsolute, join } = require('node:path');
async function main() {
  assert.equal(process.platform, 'darwin');
  const [executablePath, output] = process.argv.slice(2);
  assert.ok(isAbsolute(executablePath) && isAbsolute(output));
  assert.match(process.env.GITHUB_SHA || '', /^[a-f0-9]{40}$/);
  assert.match(process.env.OMH_DESKTOP_PACKAGE_SHA256 || '', /^[a-f0-9]{64}$/);
  const root = await mkdtemp(join(tmpdir(), 'omh-mac-attachment-'));
  let app;
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(HOME|PATH|TMPDIR|LANG)$/i.test(k)));
    Object.assign(env, { XDG_CONFIG_HOME:join(root,'config'), OMH_WORKSPACE:join(root,'workspace'), OMH_STATE_DIR:join(root,'state') });
    const file = join(root,'proof.txt');
    const contents = 'OMH mounted macOS attachment fixture\n';
    await writeFile(file, contents);
    app = await _electron.launch({executablePath, env, args:['--disable-gpu','--user-data-dir='+join(root,'profile')],timeout:45000});
    const page = await app.firstWindow({timeout:45000});
    await page.locator('#message').waitFor({timeout:45000});
    const editor = page.locator('#message');
    await editor.fill('Unsent attachment draft.');
    let requests=0;
    page.on('request', r => { if(r.method()==='POST' && new URL(r.url()).pathname==='/api/chat') requests++; });
    const input = page.getByLabel('Choose files',{exact:true});
    await input.evaluate(el => {
      window.__omhAttachmentObservation=null;
      el.addEventListener('change',async e=>{
        const [f]=e.currentTarget.files;
        window.__omhAttachmentObservation={name:f?.name, text:f?await f.text():null};
      },{capture:true,once:true});
    });
    await input.setInputFiles(file);
    await page.waitForFunction(() => window.__omhAttachmentObservation!==null);
    assert.deepEqual(await page.evaluate(() => window.__omhAttachmentObservation), {name:'proof.txt',text:contents});
    const remove=page.getByRole('button',{name:'Remove proof.txt',exact:true});
    await remove.waitFor({timeout:15000});
    assert.equal(await editor.inputValue(),'Unsent attachment draft.');
    await remove.click();
    await remove.waitFor({state:'detached'});
    assert.equal(await editor.inputValue(),'Unsent attachment draft.');
    assert.equal(requests,0);
    await mkdir(output,{recursive:true});
    await writeFile(join(output,'macos-attachment.json'),JSON.stringify({platform:process.platform,commitSha:process.env.GITHUB_SHA,
      packageSha256:process.env.OMH_DESKTOP_PACKAGE_SHA256,selectedBytesMatched:true,draftPreserved:true,chatRequests:0,nativeDialogVerified:false})+'\n');
    console.log('PASS: mounted app attachment bytes, remove, no send and draft preservation. UNTESTED: native Cocoa dialog.');
  } finally {
    try { await app?.close(); } finally { await rm(root,{recursive:true,force:true}); }
  }
}
main().catch(()=>{console.error('Mounted Mac attachment test failed');process.exitCode=1;});
