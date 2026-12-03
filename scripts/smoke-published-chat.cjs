// For the pinned v0.1.0-beta.1 desktop packages, which ship the classic dashboard.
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

async function exercise() {
  assert.ok(process.env.GEMINI_API_KEY, 'Repository Gemini credential is required');
  const application = await launch();
  try {
    const page = await application.firstWindow();
    await page.locator('#chat-provider').selectOption('gemini');
    await page.locator('#chat-input').fill('Reply with exactly the word ORBIT.');
    await page.locator('#chat-send').click();
    const reply = await page.locator('.chat-message.assistant p').innerText({timeout: 45000});
    assert.match(reply, /\bORBIT\b/i, 'Expected the requested word in the provider reply');
    console.log('The published Electron window displayed the requested Gemini reply.');
  } finally {
    await application.close();
  }
  const restarted = await launch();
  try {
    const page = await restarted.firstWindow();
    await page.locator('#chat-provider').selectOption('gemini');
    await page.locator('#chat-input').waitFor({state: 'visible'});
    assert.equal(await page.locator('.chat-message').count(), 0);
    await page.screenshot({path: join(process.env.RUNNER_TEMP, 'omh-desktop-restart.png')});
    console.log('The restarted desktop window loaded a fresh conversation.');
  } finally {
    await restarted.close();
  }
}

exercise().catch(() => {
  console.error('Installed desktop Gemini conversation failed.');
  process.exitCode = 1;
});
