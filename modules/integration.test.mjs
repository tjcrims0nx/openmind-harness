import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
const root=resolve(import.meta.dirname,'..');
function run(script,args=[],env=process.env,input=''){return new Promise((ok,fail)=>{const p=spawn(process.execPath,[join(root,'scripts',script),...args],{cwd:root,env,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';p.stdout.on('data',x=>stdout+=x);p.stderr.on('data',x=>stderr+=x);p.on('error',fail);p.on('close',code=>ok({code,stdout,stderr}));p.stdin.end(input);});}
test('MCP stdio speaks newline-delimited JSON-RPC',async()=>{const req=[{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}},{jsonrpc:'2.0',id:2,method:'tools/list'}].map(JSON.stringify).join('\n')+'\n';const x=await run('omh-mcp.mjs',[],process.env,req);assert.equal(x.code,0,x.stderr);const rows=x.stdout.trim().split('\n').map(JSON.parse);assert.equal(rows.length,2);assert.equal(rows[0].id,1);assert.ok(rows[1].result.tools.some(t=>t.name==='omh_status'));});
test('native installer dry-run preserves existing configuration and check fails closed',async()=>{
 const d=await mkdtemp(join(tmpdir(),'omh-'));
 try{
  const home=join(d,'.config','opencode');await mkdir(home,{recursive:true});
  const config=join(home,'opencode.json');const original=JSON.stringify({model:'google/demo',mcp:{other:{type:'remote',url:'https://example.com'}}});
  await writeFile(config,original);
  const dest=join(d,'native runtime');
  const env={...process.env,HOME:d,XDG_CONFIG_HOME:join(d,'.config'),OMH_NATIVE_INSTALL_DIR:dest};
  const dry=await run('install-native-runtime.mjs',['--dry-run'],env);
  assert.equal(dry.code,0,dry.stderr);assert.equal(dry.stdout.trim(),dest);
  await assert.rejects(readFile(join(dest,'.omh-native-install.json')),{code:'ENOENT'});
  assert.notEqual((await run('install-native-runtime.mjs',['--check'],env)).code,0);
  await mkdir(dest);const sentinel=join(dest,'user-state');await writeFile(sentinel,'preserve');
  const install=await run('install-native-runtime.mjs',[],env);
  assert.notEqual(install.code,0);assert.match(install.stderr,/already exists/);
  assert.equal(await readFile(sentinel,'utf8'),'preserve');
  assert.equal(await readFile(config,'utf8'),original);
 }finally{await rm(d,{recursive:true,force:true});}
});
