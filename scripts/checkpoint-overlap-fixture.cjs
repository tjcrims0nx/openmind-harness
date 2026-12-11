'use strict';
// CI only: create an instrumented copy of an already installed Windows app.
// The original NSIS install and all publishable build outputs remain untouched.
const assert = require('node:assert/strict');
const { cp, mkdtemp, readFile, rename, rm, writeFile } = require('node:fs/promises');
const { join, dirname, basename } = require('node:path');
const { verifyProductionArchive } = require('../desktop/production-archive.cjs');

const anchor = ' // An existing file that disappears during recovery must stay protected.';
const barrier = `
 // Bounded coordination for the installed Windows CI race test. The
 // harness supplies a disposable profile and explicitly opens DevTools.
 if(result==='decrypt'&&process.platform==='win32'&&process.env.OMH_TEST_CHECKPOINT_OVERLAP==='1'&&
    app.commandLine.hasSwitch('remote-debugging-port')&&app.commandLine.hasSwitch('user-data-dir')){
  const gate=join(app.getPath('userData'),'ci-checkpoint-overlap');
  await writeFile(gate+'.waiting','decrypt',{flag:'wx',mode:0o600});
  const deadline=Date.now()+30000;
  while(!existsSync(gate+'.release')){
   if(Date.now()>=deadline)throw Error('Checkpoint overlap test did not release the barrier');
   await new Promise(resolve=>setTimeout(resolve,50));
  }
 }
`.slice(1);

function instrumentEntry(main) {
  const parts = main.split(anchor);
  assert.equal(parts.length, 2, 'Expected one checkpoint recovery retry boundary');
  assert.ok(!main.includes("OMH_TEST_CHECKPOINT_OVERLAP"), 'Entry has already been instrumented');
  return parts[0] + barrier + anchor + parts[1];
}

async function stageWindowsRecoveryApp(asar, installedExecutable, scratchRoot) {
  const installedArchive = join(dirname(installedExecutable), 'resources', 'app.asar');
  const payload = await readFile(installedArchive);
  const original = verifyProductionArchive(asar, installedArchive);
  const copy = join(scratchRoot, 'recovery-only-app');
  const unpacked = await mkdtemp(join(scratchRoot, 'recovery-asar-'));
  await cp(dirname(installedExecutable), copy, {recursive: true, errorOnExist: true, force: false});
  const archive = join(copy, 'resources', 'app.asar');
  const replacement = archive + '.fixture';
  try {
    asar.extractAll(archive, unpacked);
    const instrumented = instrumentEntry(original);
    await writeFile(join(unpacked, 'main.cjs'), instrumented);
    await asar.createPackage(unpacked, replacement);
    assert.equal(asar.extractFile(replacement, 'main.cjs').toString('utf8'), instrumented);
    await rm(archive);
    await rename(replacement, archive);
    asar.uncache(archive);
    asar.uncache(replacement);
  } finally {
    await rm(unpacked, {recursive: true, force: true});
  }
  // Reopen the real installer payload after staging the copy.
  assert.ok((await readFile(installedArchive)).equals(payload), 'Installed archive changed during staging');
  assert.equal(verifyProductionArchive(asar, installedArchive), original);
  return join(copy, basename(installedExecutable));
}
module.exports = {instrumentEntry, stageWindowsRecoveryApp};
