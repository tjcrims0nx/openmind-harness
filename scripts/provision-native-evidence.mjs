/** Explicit native evidence registration. No automatic enablement or legacy import. */
import {mkdir,lstat,realpath,writeFile,stat} from 'node:fs/promises';
import {join,isAbsolute,resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
const bundledServer=fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url));
async function absent(path){
 try{await lstat(path);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}
}
export async function provisionNativeEvidence(configHome,database){
 if(typeof configHome!=='string'||!isAbsolute(configHome)||typeof database!=='string'||!isAbsolute(database))throw Error('Absolute configuration and database paths required');
 const home=await realpath(configHome);
 if(!await absent(join(home,'opencode','omh-evidence-audit')))throw Error('Legacy evidence audit remains; migrate offline first');
 const db=await realpath(database);
 if(!(await stat(db)).isFile())throw Error('Evidence database must be a regular file');
 if(!(await lstat(bundledServer)).isFile())throw Error('Bundled evidence server unavailable');
 const profile=join(home,'openmind-harness');
 try{await mkdir(profile,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const info=await lstat(profile);
 if(!info.isDirectory()||(process.platform!=='win32'&&(info.uid!==process.getuid()||(info.mode&0o077))))throw Error('Private native profile required');
 const path=join(profile,'evidence.json');
 const entry={type:'local',command:[process.execPath,bundledServer],enabled:false,timeout:10000,environment:{OMJB_DB_PATH:db}};
 await writeFile(path,JSON.stringify({mcp:{'omjb-evidence':entry}},null,2)+'\n',{flag:'wx',mode:0o600});
 return path;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv.length!==3)throw Error('Usage: node scripts/provision-native-evidence.mjs ABSOLUTE_DATABASE_PATH');
 console.log(await provisionNativeEvidence(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),process.argv[2]));
}
