'use strict';
const {createHash} = require('node:crypto');
const {createReadStream} = require('node:fs');
const {stat, writeFile} = require('node:fs/promises');
const {join} = require('node:path');
const { version } = require('./package.json');

const suffixes = {
 linux: ['linux-amd64.deb', 'linux-x86_64.AppImage'],
 mac: ['mac-arm64.dmg', 'mac-arm64.zip'],
 win: ['win-x64.exe', 'win-x64-portable.exe'],
};

async function verify(target) {
 if (!Object.hasOwn(suffixes, target)) throw new Error('Expected package target: linux, mac or win');
 const directory = join(__dirname, '..', 'dist', 'desktop');
 const resources = {
  linux: ['linux-unpacked','resources'],
  win: ['win-unpacked','resources'],
  mac: ['mac-arm64','OpenMind Harness.app','Contents','Resources'],
 };
 const ui = join(directory,...resources[target],'omh-runtime','frontend-next','dist');
 const index = await stat(join(ui,'index.html'));
 if (!index.isFile() || index.size === 0) throw new Error('Packaged OpenUI entrypoint is missing or empty');
 const manifest = [];
 for (const suffix of suffixes[target]) {
  const name = `OMH-Desktop-${version}-${suffix}`;
  const path = join(directory, name);
  const file = await stat(path);
  if (!file.isFile() || file.size === 0) throw new Error(`Missing or empty installer: ${name}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  manifest.push(`${hash.digest('hex')}  ${name}`);
 }
 await writeFile(join(directory, 'SHA256SUMS.txt'), manifest.join('\n') + '\n');
}

verify(process.argv[2]).catch(error => {
 console.error(error.message);
 process.exitCode = 1;
});
