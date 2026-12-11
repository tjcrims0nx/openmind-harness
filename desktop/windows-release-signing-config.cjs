'use strict';
// Only invoked by the manually approved Windows signing workflow.
const { writeFileSync } = require('node:fs');
const { build } = require('./package.json');
const { resolve } = require('node:path');

function config(env) {
  const required = name => {
    const value = env[name]?.trim();
    if (!value || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Configure ' + name);
    return value;
  };
  const endpoint = new URL(required('OMH_AZURE_SIGNING_ENDPOINT'));
  if (endpoint.protocol !== 'https:' || !/^[a-z0-9-]+\.codesigning\.azure\.net$/.test(endpoint.hostname) ||
     endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw new Error('Expected a regional public Azure Artifact Signing endpoint');
  }
  const name = label => {
    const value = required(label);
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(value)) throw new Error('Invalid ' + label);
    return value;
  };
  return {
    ...build,
    forceCodeSigning: true,
    win: {
      ...build.win,
      signAndEditExecutable: true,
      azureSignOptions: {
        publisherName: required('OMH_WINDOWS_PUBLISHER_NAME'),
        endpoint: endpoint.origin,
        codeSigningAccountName: name('OMH_AZURE_SIGNING_ACCOUNT'),
        certificateProfileName: name('OMH_AZURE_SIGNING_PROFILE'),
        fileDigest: 'SHA256',
        timestampRfc3161: 'http://timestamp.acs.microsoft.com',
        timestampDigest: 'SHA256',
      },
    },
  };
}
module.exports = { config };
if (require.main === module) {
  if (!process.argv[2]) throw new Error('Output path required');
  writeFileSync(resolve(process.argv[2]), JSON.stringify(config(process.env), null, 2), {flag:'wx'});
}
