import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {PluginRegistry} from './plugin-registry.mjs';
test('plugin registry requires reviewed activation',async()=>{const d=await mkdtemp(join(tmpdir(),'omh-'));try{const file=join(d,'plugins.json');const r=await new PluginRegistry(file).load();await assert.rejects(r.register({name:'safe.plugin',version:'1.0.0'}),/approval/);await r.register({name:'safe.plugin',version:'1.0.0',capabilities:['files.read'],approved:true});assert.deepEqual(r.allowedCapabilities(),[]);await assert.rejects(r.enable('safe.plugin'),/approval/);await r.enable('safe.plugin',{approved:true});assert.deepEqual(r.allowedCapabilities(),['files.read']);const reloaded=await new PluginRegistry(file).load();assert.equal(reloaded.list()[0].enabled,true);await reloaded.disable('safe.plugin');assert.deepEqual(reloaded.allowedCapabilities(),[]);}finally{await rm(d,{recursive:true,force:true});}});

test('invalid persisted manifests are quarantined before capabilities are reported',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'omh-registry-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'plugins.json');
 const registry=new PluginRegistry(file);
 const plugin=await registry.register({name:'review.plugin',version:'1.0.0',capabilities:['files.read'],approved:true});
 for(const plugins of [
  [{...plugin,enabled:'false'}],
  [plugin,{...plugin,enabled:true}],
  [{...plugin,enabled:true,capabilities:'files.read'}],
  [null],
 ]){
  const original=JSON.stringify({version:1,plugins});
  await writeFile(file,original);
  await registry.load();
  assert.deepEqual(registry.allowedCapabilities(),[]);
  assert.deepEqual(registry.list(),[]);
  assert.equal(registry.recovered,true);
  assert.equal(await readFile(join(dir,registry.quarantined),'utf8'),original);
 }
});

test('registration errors leave the installed manifests intact',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'omh-manifest-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'plugins.json');
 const registry=new PluginRegistry(file);
 const manifest={name:'review.plugin',version:'1.0.0',capabilities:['files.read'],approved:true};
 await registry.register(manifest);
 const original=await readFile(file,'utf8');
 for(const change of [{name:''},{version:'one'},{description:3},{capabilities:['bad name']}]){
  await assert.rejects(registry.register({...manifest,...change}),/Invalid plugin manifest/);
 }
 await assert.rejects(registry.register(manifest),/already registered/);
 assert.equal(await readFile(file,'utf8'),original);
});

test('underscore names and capabilities register; other invalid names still rejected',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'omh-underscore-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'plugins.json');
 const registry=new PluginRegistry(file);
 const plugin=await registry.register({name:'omh_mcp',version:'0.1.0',capabilities:['omh_status','omjb_list_runs'],approved:true});
 assert.equal(plugin.name,'omh_mcp');
 assert.deepEqual(plugin.capabilities,['omh_status','omjb_list_runs']);
 for(const name of ['Bad.Name','1plugin','bad name','']){
  await assert.rejects(registry.register({name,version:'1.0.0',capabilities:['files.read'],approved:true}),/Invalid plugin manifest/);
 }
 for(const capabilities of [['Bad_Cap'],['bad name'],['']]){
  await assert.rejects(registry.register({name:'valid.name',version:'1.0.0',capabilities,approved:true}),/Invalid plugin manifest/);
 }
});
