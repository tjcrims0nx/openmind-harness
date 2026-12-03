// For the pinned v0.1.0-beta.1 Linux DEB, which ships the classic dashboard.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');

async function exercise() {
  assert.ok(process.env.GEMINI_API_KEY, 'Repository Gemini credential is required');
  const application = await _electron.launch({
    executablePath: '/usr/bin/openmind-harness-desktop',
    args: ['--disable-gpu'],
    env: {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      DISPLAY: process.env.DISPLAY,
      XAUTHORITY: process.env.XAUTHORITY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    },
  });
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
}

exercise().catch(() => {
  console.error('Installed desktop Gemini conversation failed.');
  process.exitCode = 1;
});
