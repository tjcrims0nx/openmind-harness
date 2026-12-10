import {build} from 'esbuild';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
await mkdir(resolve(root,'dist'),{recursive:true});
const out=await build({absWorkingDir:root,entryPoints:['bridge.mjs'],outfile:'dist/bridge.mjs',bundle:true,
 platform:'node',target:'node22',format:'esm',metafile:true,legalComments:'inline',
 banner:{js:"import {createRequire as __bridgeCreateRequire} from 'node:module'; const require=__bridgeCreateRequire(import.meta.url);"}});
const packages=new Set();
for(const input of Object.keys(out.metafile.inputs)){
 const match=/^(.+\/node_modules\/|node_modules\/)((?:@[^/]+\/)?[^/]+)\//.exec(input);
 if(match)packages.add(match[1]+match[2]);
}
const notices=[];
for(const path of [...packages].sort()){
 const dir=resolve(root,path), meta=JSON.parse(await readFile(resolve(dir,'package.json'),'utf8'));
 const entries=(await readdir(dir)).filter(name=>/^(licen[cs]e|copying|notice)(\.|$)/i.test(name)).sort();
 if(!entries.length)throw Error('Missing dependency license: '+meta.name);
 for(const entry of entries)notices.push(meta.name+'@'+meta.version+' '+entry+'\n'+await readFile(resolve(dir,entry),'utf8'));
}
await writeFile(resolve(root,'dist','THIRD-PARTY-NOTICES.txt'),notices.join('\n\n'));
