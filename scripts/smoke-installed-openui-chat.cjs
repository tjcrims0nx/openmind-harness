'use strict';
// Run against an actual installed candidate, never a mock API or source Electron.
const assert = require('node:assert/strict');
const { _electron } = require('playwright-core');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, isAbsolute } = require('node:path');

async function main() {
  const key = process.env.GEMINI_API_KEY;
  assert.ok(key, 'Live Gemini credential required');
  assert.ok(process.env.OMH_TEST_APP && isAbsolute(process.env.OMH_TEST_APP), 'Installed application path required');
  assert.match(process.env.OMH_TEST_COMMIT || '', /^[a-f0-9]{40}$/);
  assert.match(process.env.OMH_TEST_PACKAGE_SHA256 || '', /^[a-f0-9]{64}$/);
  const output = process.env.OMH_TEST_OUTPUT;
  assert.ok(output && isAbsolute(output), 'Evidence output directory required');
  const root = await mkdtemp(join(tmpdir(), 'omh-live-gui-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(HOME|PATH|DISPLAY|XAUTHORITY|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH|LANG)$/i.test(name)));
  Object.assign(env, { GEMINI_API_KEY: key, XDG_CONFIG_HOME: join(root, 'config'),
    OMH_WORKSPACE: join(root, 'workspace'), OMH_STATE_DIR: join(root, 'state') });
  await mkdir(output, { recursive: true });
  await mkdir(env.XDG_CONFIG_HOME, { recursive: true });
  let app;
  async function launch() {
    app = await _electron.launch({ executablePath: process.env.OMH_TEST_APP,
      args: ['--disable-gpu', '--user-data-dir=' + join(root, 'profile')], env, timeout: 45000 });
    const page = await app.firstWindow({ timeout: 45000 });
    await page.locator('.omh-shell .composer #message').waitFor({ timeout: 45000 });
    assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\//);
    await page.waitForFunction(() => {
      const opt = document.querySelector('#chat-provider option[value="gemini"]');
      return !!opt && !opt.disabled;
    }, null, { timeout: 30000 });
    return page;
  }
  try {
    const page = await launch();
    await page.locator('#chat-provider').selectOption('gemini');
    const prompt = 'Reply with exactly the word ORBIT.';
    await page.locator('#message').fill(prompt);
    await page.locator('.composer button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('.notice')?.textContent?.startsWith('Response from '), null, { timeout: 90000 });
    assert.equal(await page.locator('.message.user').count(), 1);
    assert.equal(await page.locator('.message.assistant').count(), 1);
    assert.equal(await page.locator('.message.user p').innerText(), prompt);
    assert.match(await page.locator('.message.assistant > div').innerText(), /\bORBIT\b/i);
    const draft = 'Unsaved live-chat test draft';
    await page.locator('#message').fill(draft);
    await page.waitForFunction(draft => window.omhDesktopChat.read()?.draft === draft, draft);
    await page.reload();
    await page.waitForFunction(() => {
      const s = window.omhDesktopChat?.read();
      return s?.history?.length === 2 && document.querySelector('.message.assistant')?.textContent?.toUpperCase().includes('ORBIT');
    });
    assert.equal(await page.locator('#message').inputValue(), draft);
    assert.equal(await page.locator('#chat-provider').inputValue(), 'gemini');
    assert.ok(!(await page.evaluate(() => JSON.stringify(window.omhDesktopChat.read()) + document.body.innerText)).includes(key), 'Credential exposed in UI/checkpoint');
    await page.screenshot({ path: join(output, 'live-chat-renderer-reload.png') });
    await app.close(); app = null;
    const restarted = await launch();
    // The existing checkpoint is process-memory only; explicitly document
    // this limitation rather than reporting durable persistence as a pass.
    assert.equal(await restarted.locator('.message').count(), 0);
    assert.equal(await restarted.locator('#message').inputValue(), '');
    await restarted.screenshot({ path: join(output, 'full-restart.png') });
    await writeFile(join(output, 'result.json'), JSON.stringify({
      commit: process.env.OMH_TEST_COMMIT, installerSha256: process.env.OMH_TEST_PACKAGE_SHA256,
      platform: process.platform, liveProvider: 'gemini', liveReplyRendered: true,
      rendererReloadRestoredChatAndDraft: true, fullProcessRestart: true,
      durableConversationPersistence: false, credentialAbsentFromUiAndCheckpoint: true
    }, null, 2));
    console.log('PASS: installed OpenUI live Gemini reply, renderer reload recovery and fresh process restart; durable persistence not implemented.');
  } finally {
    if (app) await app.close();
    await rm(root, { recursive: true, force: true });
  }
}
main().catch(() => { console.error('Installed OpenUI live-chat acceptance failed (details suppressed to avoid credential leakage).'); process.exitCode = 1; });
