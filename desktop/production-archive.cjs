'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const barrierMarker = /OMH_TEST_CHECKPOINT_OVERLAP|ci-checkpoint-overlap|Checkpoint overlap test did not release/;

function verifyProductionArchive(asar, archive) {
  const entries = asar.listPackage(archive).map(name => name.replace(/\\/g, '/'));
  const main = asar.extractFile(archive, 'main.cjs').toString('utf8');
  assert.ok(!entries.some(name => /checkpoint[-_]overlap|startup[-_]recovery[-_]barrier/i.test(name)),
    'Recovery test fixture is present in the production archive');
  assert.ok(!barrierMarker.test(main), 'Recovery test barrier is present in the production entrypoint');
  const expected = readFileSync(join(__dirname, 'main.cjs'), 'utf8');
  const normalize = source => source.replace(/\r\n/g, '\n');
  assert.ok(normalize(main) === normalize(expected), 'Packaged entrypoint differs from the verified source');
  return main;
}

module.exports = {verifyProductionArchive};
