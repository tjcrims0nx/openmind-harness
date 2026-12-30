'use strict';
const {createRequire} = require('node:module');
const {verifyProductionArchive} = require('./production-archive.cjs');
const {createHash} = require('node:crypto');
const {createReadStream} = require('node:fs');
const {stat, writeFile, readFile, lstat, readdir} = require('node:fs/promises');
const {join} = require('node:path');
const {version,build} = require('./package.json');

const suffixes = {
 linux: ['linux-amd64.deb', 'linux-x86_64.AppImage'],
 win: ['win-x64.exe', 'win-x64-portable.exe'],
 mac: ['mac-arm64.dmg'],
};

async function listRuntimeFiles(directory,prefix=''){
 const files=[];
 for(const item of await readdir(directory,{withFileTypes:true})){
  const relative=prefix+item.name;
  if(item.isDirectory())files.push(...await listRuntimeFiles(join(directory,item.name),relative+'/'));
  else if(item.isFile())files.push(relative);
  else throw Error('Unexpected non-regular packaged runtime resource: '+relative);
 }
 return files.sort();
}
async function verify(target, option) {
 if (!Object.hasOwn(suffixes, target)) throw new Error('Expected package target: linux, win or mac');
 if (option !== undefined && option !== '--primary-only') throw new Error('Unknown verification option');
 const selectedSuffixes = option === '--primary-only' ? suffixes[target].slice(0, 1) : suffixes[target];
 const directory = join(__dirname, '..', 'dist', 'desktop');
 const resources = {
  linux: ['linux-unpacked','resources'],
  win: ['win-unpacked','resources'],
  mac: ['mac-arm64','OpenMind Harness.app','Contents','Resources'],
 };
 const asar = createRequire(require.resolve('app-builder-lib/package.json'))('@electron/asar');
 verifyProductionArchive(asar, join(directory,...resources[target],'app.asar'));
 console.log('PASS: production application archive has no recovery test barrier.');
 if(target==='win'){
  const resourceRoot=join(directory,...resources[target]);
  const bundle=join(resourceRoot,'python-wasi-runtime');
  const exists=await lstat(bundle).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
  if(exists){
   const {enumerate}=require('./python-wasi-runtime.cjs');
   const manifest=asar.extractFile(join(resourceRoot,'app.asar'),'python-wasi-manifest.json').toString('utf8');
   if(manifest!==JSON.stringify(enumerate(bundle))+'\n')throw Error('Packaged Windows WASI inventory differs from sealed manifest');
   console.log('PASS: packaged Windows WASI runtime matches sealed manifest.');
  }else if(process.env.OMH_EXPECT_WINDOWS_WASI==='1'){
   throw Error('Required packaged Windows WASI runtime is missing');
  }
 }

 if(target==='mac'){
  const helper=await lstat(join(directory,...resources[target],'omh-runtime','modules','bin','omh-verify-owned-process'));
  if(!helper.isFile()||!helper.size||!(helper.mode&0o111))throw Error('Native Mac evidence matcher missing or non-executable');
 }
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
 for(const name of ['modules/omjb-portable-transport.mjs','dashboard','opencode.json','modules/agent-runner.mjs','modules/opencode-session.mjs','scripts/install-omh-runtime.mjs','scripts/delete-env.sh','commands/delete-env.md','scripts/set-custom-endpoint.sh','commands/custom-endpoint.md','scripts/set-autonomy.sh','plugins/openmind-guard/index.js','eval/run.sh','scripts/antigravity-bridge.mjs','scripts/antigravity-login.mjs']){
  const legacy=await lstat(join(runtime,name)).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(legacy)throw new Error('Retired component must not be packaged: '+name);
 }
 const scripts = (await readdir(join(runtime,'scripts'))).sort();
 if (scripts.join(',') !== 'migrate-evidence-audit.mjs,omh-dashboard.mjs,provision-native-evidence.mjs') {
  throw new Error('Desktop runtime contains missing or unexpected scripts');
 }
 // Require an exact inventory, not merely the absence of a few legacy names.
 for(const resource of build.extraResources.filter(x=>x.to!=='omh-runtime/frontend-next/dist')){
  const expected=resource.to==='omh-runtime/modules'?
   [...resource.filter,...(target==='win'?['bin/omh-executor.exe']:target==='mac'?['bin/omh-verify-owned-process']:[])]:resource.filter;
  if(!Array.isArray(expected)||expected.some(name=>/[*?!]/.test(name)))throw Error('Desktop runtime requires an explicit file allowlist: '+resource.to);
  const actual=await listRuntimeFiles(join(directory,...resources[target],resource.to));
  if(JSON.stringify(actual)!==JSON.stringify([...expected].sort()))throw Error('Unexpected or missing files in '+resource.to+': '+actual.join(', '));
 }
 // Check the entire runtime root as well as each declared resource directory.
 // Otherwise an undeclared sibling directory could escape the per-resource checks.
 const allowed=new Set();
 for(const resource of build.extraResources){
  const prefix=resource.to.replace(/^omh-runtime\//,'');
  if(resource.to=== 'omh-runtime/frontend-next/dist'){
   for(const file of await listRuntimeFiles(ui))allowed.add(prefix+'/'+file);
  }else{
   for(const file of resource.filter)allowed.add(prefix+'/'+file);
  }
 }
 if(target==='win')allowed.add('modules/bin/omh-executor.exe');
 if(target==='mac')allowed.add('modules/bin/omh-verify-owned-process');
 const inventory=await listRuntimeFiles(runtime);
 const unexpected=inventory.filter(file=>!allowed.has(file));
 const missing=[...allowed].filter(file=>!inventory.includes(file));
 if(unexpected.length||missing.length)throw Error('Runtime inventory mismatch: '+JSON.stringify({unexpected,missing}));
 const manifest = [];
 for (const suffix of selectedSuffixes) {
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

verify(process.argv[2], process.argv[3]).catch(error => {
 console.error(error.message);
 process.exitCode = 1;
});
