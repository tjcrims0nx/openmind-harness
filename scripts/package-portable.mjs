#!/usr/bin/env node
/**
 * Assemble a portable OMH runtime distribution.
 * Requires Node.js 22+ on the target; does not bundle OpenCode or providers.
 * No code is executed from the user's home during packaging.
 */
import {cp,mkdir,rm,writeFile,access} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const target=process.argv[2] || process.platform;
if(!/^(linux|win32|android)$/.test(target))throw Error('Unsupported package target: '+target);
const dest=resolve(root,'dist','omh-runtime-'+({win32:'windows',android:'termux',linux:'linux'}[target]));
if(target==='win32'){
 const binary=join(root,'modules','bin','omh-executor.exe');
 if(process.platform==='win32'){
  const built=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',join(root,'native','windows','build.ps1')],{stdio:['ignore',2,2]});
  if(built.status!==0)throw Error('Windows executor build failed');
 }
 await access(binary);
}
await rm(dest,{recursive:true,force:true});
await mkdir(join(dest,'bin'),{recursive:true});
await mkdir(join(dest,'scripts'),{recursive:true});
await mkdir(join(dest,'plugins'),{recursive:true});
// The legacy dashboard/ assets are not shipped: the server returns 404
// for /classic and /dashboard.js, and desktop packages already reject a
// packaged dashboard/. The app icon used by OpenUI is already in
// frontend-next/dist via copy-assets.mjs (from assets/brand/app-icon.webp);
// the OpenUI licence is bundled there as OpenUI-LICENSE.txt. The Orbitron
// font is legacy-only and is not used by OpenUI.
const excluded=new Set(['agent-runner.mjs','opencode-session.mjs','opencode.json','install-omh-runtime.mjs']);
for(const path of ['modules','lib','plugins/omjb-mcp','LICENSE'])
 await cp(join(root,path),join(dest,path),{recursive:true,filter:source=>{
  const name=source.split(/[\\/]/).at(-1);
  if(source.startsWith(join(root,'modules','bin')))return target==='win32'&&['bin','omh-executor.exe'].includes(name);
  return !excluded.has(name)&&!name.endsWith('.test.mjs');
 }});
for(const name of ['omh-runtime.mjs','omh-daemon.mjs','omh-dashboard.mjs','omh-mcp.mjs','omh-live.mjs','migrate-evidence-audit.mjs','provision-native-evidence.mjs'])
 await cp(join(root,'scripts',name),join(dest,'scripts',name),{recursive:true});
if(target==='linux')await cp(join(root,'scripts','run-delegated-sandbox.sh'),join(dest,'scripts','run-delegated-sandbox.sh'));
const frontend=join(root,'frontend-next','dist');
if(process.argv.includes('--with-openui') || await access(join(frontend,'index.html')).then(()=>true,()=>false)){
 await access(join(frontend,'index.html'));
 await cp(frontend,join(dest,'frontend-next','dist'),{recursive:true});
}
const unix='#!/usr/bin/env sh\nset -eu\nDIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"\nexec node "$DIR/scripts/omh-runtime.mjs" "$@"\n';
const dashboard='#!/usr/bin/env sh\nset -eu\nDIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"\nexec node "$DIR/scripts/omh-dashboard.mjs" "$@"\n';
const windows='@echo off\r\nset "OMH_DIR=%~dp0.."\r\nnode "%OMH_DIR%\\scripts\\omh-runtime.mjs" %*\r\nexit /b %ERRORLEVEL%\r\n';
const windowsDash='@echo off\r\nset "OMH_DIR=%~dp0.."\r\nnode "%OMH_DIR%\\scripts\\omh-dashboard.mjs" %*\r\nexit /b %ERRORLEVEL%\r\n';
await writeFile(join(dest,'bin','omh'),unix,{mode:0o755});
await writeFile(join(dest,'bin','omh-dashboard'),dashboard,{mode:0o755});
await writeFile(join(dest,'bin','omh.cmd'),windows);
await writeFile(join(dest,'bin','omh-dashboard.cmd'),windowsDash);
await writeFile(join(dest,'README.txt'),[
 'OpenMind Harness portable runtime',
 'Target: '+target,
 'Requires: Node.js 22 or newer installed separately.',
 'This is a portable runnable package, NOT a standalone native executable.',
 'Provider credentials are not bundled. No external agent CLI is required.',
 'Linux/Termux: sh bin/omh status',
 'Windows: bin\\omh.cmd status',
 'Dashboard: sh bin/omh-dashboard (Unix) or bin\\omh-dashboard.cmd (Windows)',
 'Dashboard is local-only on 127.0.0.1; run from a trusted workspace.',
 'Native agent tasks require explicit native engine selection, configured Gemini and separate tool approvals.',
 'Linux Bubblewrap isolation depends on actual kernel support; unsupported platforms fail closed.',
 'Evidence migration and provisioning are explicit offline/operator actions; never automatically enabled.',
 'See https://github.com/tjcrims0nx/openmind-harness for documentation.',
 ''
].join('\n'));
for(const p of ['scripts/omh-runtime.mjs','scripts/omh-dashboard.mjs','modules/sandbox.mjs','modules/omjb-portable-transport.mjs'])await access(join(dest,p));
for(const path of ['opencode.json','modules/agent-runner.mjs','modules/opencode-session.mjs','scripts/install-omh-runtime.mjs','dashboard','scripts/delete-env.sh','commands/delete-env.md','scripts/set-custom-endpoint.sh','commands/custom-endpoint.md','scripts/set-autonomy.sh','plugins/openmind-guard/index.js','eval/run.sh','scripts/antigravity-bridge.mjs','scripts/antigravity-login.mjs']){
 if(await access(join(dest,path)).then(()=>true,()=>false))throw Error('Retired component in portable package: '+path);
}
console.log(dest);
