'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {config} = require('./windows-release-signing-config.cjs');
const base = require('./package.json').build;
const settings = {
  OMH_AZURE_SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net/',
  OMH_AZURE_SIGNING_ACCOUNT: 'test-account',
  OMH_AZURE_SIGNING_PROFILE: 'test-profile',
  OMH_WINDOWS_PUBLISHER_NAME: 'Example Publisher',
};

test('Windows signing is required and does not change the production package inventory', () => {
  const c = config(settings);
  assert.equal(c.forceCodeSigning, true);
  assert.equal(c.win.signAndEditExecutable, true);
  assert.deepEqual(c.win.target, ['nsis','portable']);
  assert.equal(c.win.azureSignOptions.endpoint, 'https://eus.codesigning.azure.net');
  assert.equal(c.win.azureSignOptions.publisherName, 'Example Publisher');
  assert.equal(c.win.azureSignOptions.fileDigest, 'SHA256');
  assert.equal(c.win.azureSignOptions.timestampDigest, 'SHA256');
  assert.equal(c.win.azureSignOptions.timestampRfc3161, 'http://timestamp.acs.microsoft.com');
  assert.deepEqual(c.extraResources, base.extraResources);
  assert.deepEqual(c.files, base.files);
  assert.equal(base.win.azureSignOptions, undefined);
  assert.equal(base.publish, null);
});

test('missing signing inputs stop the workflow instead of generating unsigned output', () => {
  for (const name of Object.keys(settings)) {
    assert.throws(() => config({...settings, [name]: ''}), /Configure/);
  }
});

test('only a regional Azure signing endpoint and safe profile identifiers are accepted', () => {
  for (const endpoint of [
    'http://eus.codesigning.azure.net','https://example.com','https://eus.codesigning.azure.net.example.com',
    'https://user:pass@eus.codesigning.azure.net','https://eus.codesigning.azure.net/path',
    'https://eus.codesigning.azure.net:8443','https://eus.codesigning.azure.net/?other=1',
  ]) {
    assert.throws(() => config({...settings, OMH_AZURE_SIGNING_ENDPOINT:endpoint}), /regional/);
  }
  assert.throws(() => config({...settings, OMH_AZURE_SIGNING_PROFILE:'& other-command'}), /Invalid/);
  assert.throws(() => config({...settings, OMH_WINDOWS_PUBLISHER_NAME:'Publisher\nOther'}), /Configure/);
});
