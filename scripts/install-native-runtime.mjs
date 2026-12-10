#!/usr/bin/env node
/** Install the native, single-workspace portable runtime into a new per-user directory.
 * Existing installations, user state and external provider configuration are never overwritten.
 */
import {access,cp,lstat,mkdir,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {join,resolve,isAbsolute,dirname} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
if(args.some(a=>!['--check','--dry-run'].includes(a))||args.length>1)throw Error('Usage: node scripts/install-native-runtime.mjs [--check|--dry-run]');
if(Number(process.versions.node.split('.')[0])<22)throw Error('Node.js 22+ required');
const platform=process.platform;
const target=platform==='win32'?'windows':platform==='linux'?'linux':null;
if(!target)throw Error('Native source installer currently supports Windows and Linux only');
const base=platform==='win32'?(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local')):(process.env.XDG_DATA_HOME||join(homedir(),'.local','share'));
const dest=process.env.OMH_NATIVE_INSTALL_DIR||join(base,'openmind-harness','runtime');
if(!isAbsolute(dest)||resolve(dest)===root||resolve(dest)===dirname(resolve(dest)))throw Error('Absolute dedicated runtime install directory required');
const required=['scripts/omh-runtime.mjs','scripts/omh-daemon.mjs','scripts/omh-dashboard.mjs','scripts/omh-mcp.mjs','scripts/omh-live.mjs','lib/native-gemini.mjs','modules/queue-handlers.mjs','frontend-next/dist/index.html','plugins/omjb-mcp/server.mjs','scripts/migrate-evidence-audit.mjs','scripts/provision-native-evidence.mjs','modules/bridge-audit/LICENSE','modules/bridge-audit/UPSTREAM.md','README.txt'];
const forbidden=['opencode.json','modules/agent-runner.mjs','modules/opencode-session.mjs','scripts/install-omh-runtime.mjs','dashboard','scripts/delete-env.sh','commands/delete-env.md','scripts/set-custom-endpoint.sh','commands/custom-endpoint.md','scripts/set-autonomy.sh','plugins/openmind-guard/index.js','eval/run.sh','scripts/antigravity-bridge.mjs','scripts/antigravity-login.mjs'];
const exists=async path=>{try{await lstat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
async function verify(dir){
 if(!(await lstat(dir)).isDirectory())throw Error('Install root is not a real directory');
 for(const file of required)if(!(await lstat(join(dir,file))).isFile())throw Error('Missing native runtime file: '+file);
 for(const file of forbidden)if(await exists(join(dir,file)))throw Error('Retired component present: '+file);
}
const marker=join(dest,'.omh-native-install.json');
if(args.includes('--dry-run')){console.log(dest);}
else if(args.includes('--check')){
 await verify(dest);
 const manifest=JSON.parse(await readFile(marker,'utf8'));
 if(manifest.schema!=='omh.native-install.v1'||manifest.platform!==platform)throw Error('Invalid native installation manifest');
 console.log(dest);
}else{
 if(await exists(dest))throw Error('Install directory already exists; choose a new OMH_NATIVE_INSTALL_DIR for upgrades. Existing installations are preserved.');
 await access(join(root,'frontend-next','dist','index.html'));
 const pack=spawnSync(process.execPath,[join(root,'scripts','package-portable.mjs'),platform,'--with-openui'],{cwd:root,stdio:['ignore','pipe','inherit'],encoding:'utf8'});
 if(pack.error||pack.status!==0)throw Error('Native runtime packaging failed');
 const source=join(root,'dist','omh-runtime-'+target);
 await verify(source);
 await mkdir(dirname(dest),{recursive:true,mode:0o700});
 await mkdir(dest,{mode:0o700});
 try{
  // Reserve the destination exclusively, then copy its children without overwriting.
  for(const entry of await readdir(source)){
   await cp(join(source,entry),join(dest,entry),{recursive:true,force:false,errorOnExist:true});
  }
  await verify(dest);
  await writeFile(marker,JSON.stringify({schema:'omh.native-install.v1',platform})+'\n',{flag:'wx',mode:0o600});
 }catch(error){
  // Only remove the directory exclusively created by this invocation.
  await rm(dest,{recursive:true,force:true});
  throw error;
 }
 console.log(dest);
}
