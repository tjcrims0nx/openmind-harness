// Beta.1 ships the classic dashboard. Beta.2 ships OpenUI.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const {join} = require('node:path');

function launch() {
  return _electron.launch({
    executablePath: process.env.OMH_TEST_APP,
    args: ['--disable-gpu'],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        /^(HOME|PATH|DISPLAY|XAUTHORITY|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|LOCALAPPDATA|APPDATA|USERPROFILE|PROGRAMDATA|HOMEDRIVE|HOMEPATH)$/i.test(name))),
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    },
  });
}

async function chatIsEmpty(page, input, messages) {
  await page.locator('#chat-provider option[value="gemini"]:enabled').waitFor({state: 'attached', timeout: 45000});
  await page.locator(input).waitFor({state: 'visible'});
  return (await page.locator(messages).count()) === 0;
}

let stage = 'launch';
async function exercise() {
  assert.ok(process.env.GEMINI_API_KEY, 'Repository Gemini credential is required');
  const openui = process.argv.includes('--openui');
  const input = openui ? '#message' : '#chat-input';
  const messages = openui ? '.message' : '.chat-message';
  const application = await launch();
  try {
    const page = await application.firstWindow();
    stage = 'select-provider';
    await page.locator('#chat-provider').selectOption('gemini');
    await page.locator(input).fill('Reply with exactly the word ORBIT.');
    const send = openui ? page.getByRole('button', {name: 'Send ↑', exact: true}) : page.locator('#chat-send');
    stage = 'send';
    if (openui) {
      const responsePromise = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat' && r.request().method() === 'POST');
      const [response] = await Promise.all([responsePromise, send.click()]);
      console.log('Desktop chat HTTP status:', response.status());
      if (!response.ok()) {
        const body = await response.json().catch(() => ({}));
        const match = /^Provider request failed \(HTTP (\d{3})\)$/.exec(body.error || '');
        console.error('Upstream HTTP status:', match ? match[1] : 'unavailable');
        throw new Error('Chat request failed');
      }
      stage = 'stream-completion';
      await page.waitForFunction(() => document.querySelector('.notice')?.textContent?.startsWith('Response from '), null, {timeout:45000})
        .catch(async error => {
          const state = await page.evaluate(() => {
            const notice = document.querySelector('.notice')?.textContent || '';
            return {
              interrupted: notice.includes('interrupted'),
              timeout: notice.includes('timed out'),
              replyVisible: !!document.querySelector('.message.assistant'),
              composerRestored: Boolean(document.querySelector('#message')?.value)
            };
          });
          console.error('Stream completion state:', JSON.stringify(state));
          throw error;
        });
    } else {
      await send.click();
    }
    stage = 'reply-content';
    const reply = await page.locator(openui ? '.message.assistant > div' : '.chat-message.assistant p').innerText({timeout: 45000});
    assert.match(reply, /\bORBIT\b/i, 'Expected the requested word in the provider reply');
    if (openui) {
      const incomplete = page.locator('.message.assistant .message-role').filter({hasText: /^Incomplete reply$/});
      assert.equal(await incomplete.count(), 0, 'Expected a complete provider reply');
    }
    assert.equal(await chatIsEmpty(page, input, messages), false, 'Fresh-chat check missed an existing conversation');
    console.log('The published Electron window displayed the requested Gemini reply.');
  } finally {
    await application.close();
  }
  stage = 'restart';
  const restarted = await launch();
  try {
    const page = await restarted.firstWindow();
    assert.ok(await chatIsEmpty(page, input, messages), 'Existing chat after restart');
    await page.screenshot({path: join(process.env.RUNNER_TEMP, 'omh-desktop-restart.png')});
    console.log('The restarted desktop window loaded a fresh conversation.');
  } finally {
    await restarted.close();
  }
}

exercise().catch(() => {
  console.error('Installed desktop Gemini conversation failed at', stage);
  process.exitCode = 1;
});
