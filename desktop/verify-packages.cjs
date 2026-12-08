'use strict';
const {createHash} = require('node:crypto');
const {createReadStream} = require('node:fs');
const {stat, writeFile, readFile, lstat, readdir} = require('node:fs/promises');
const {join} = require('node:path');
const { version } = require('./package.json');

const suffixes = {
 linux: ['linux-amd64.deb', 'linux-x86_64.AppImage'],
 win: ['win-x64.exe', 'win-x64-portable.exe'],
};

async function verify(target) {
 if (!Object.hasOwn(suffixes, target)) throw new Error('Expected package target: linux or win');
 const directory = join(__dirname, '..', 'dist', 'desktop');
 const resources = {
  linux: ['linux-unpacked','resources'],
  win: ['win-unpacked','resources'],
 };
 const ui = join(directory,...resources[target],'omh-runtime','frontend-next','dist');
 const index = await stat(join(ui,'index.html'));
 if (!index.isFile() || index.size === 0) throw new Error('Packaged OpenUI entrypoint is missing or empty');
 const runtime = join(directory,...resources[target],'omh-runtime');
 for (const name of ['server.mjs','query.py']) {
  const entry = await stat(join(runtime,'plugins','omjb-mcp',name));
  if (!entry.isFile() || !entry.size) throw new Error('Packaged MCP resource missing: '+name);
 }
 for(const name of ['scripts/migrate-evidence-audit.mjs','scripts/provision-native-evidence.mjs','modules/bridge-audit/LICENSE','modules/bridge-audit/UPSTREAM.md']){
  const entry=await lstat(join(runtime,name));
  if(!entry.isFile()||!entry.size)throw new Error('Required native evidence resource missing: '+name);
 }
 if(!/Blackfrost/i.test(await readFile(join(runtime,'modules','bridge-audit','UPSTREAM.md'),'utf8')))throw new Error('Packaged Blackfrost-AI attribution missing');
 for(const name of ['dashboard','opencode.json','modules/agent-runner.mjs','modules/opencode-session.mjs','scripts/install-omh-runtime.mjs']){
  const legacy=await lstat(join(runtime,name)).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(legacy)throw new Error('Retired component must not be packaged: '+name);
 }
 const scripts = (await readdir(join(runtime,'scripts'))).sort();
 if (scripts.join(',') !== 'migrate-evidence-audit.mjs,omh-dashboard.mjs,provision-native-evidence.mjs') {
  throw new Error('Desktop runtime contains missing or unexpected scripts');
 }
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
