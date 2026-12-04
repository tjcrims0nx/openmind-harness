import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {createDashboardServer} from '../scripts/omh-dashboard.mjs';
import {EvidenceMcpClient} from './omjb-lifecycle.mjs';

test('HTTP MCP serves local workspace and connected plugin tools under distinct session and client credentials',async t=>{
  const state=await mkdtemp(join(tmpdir(),'omh-http-mcp-'));
  const configPath=join(state,'opencode.json');
  const command=[process.execPath,fileURLToPath(new URL('../plugins/omjb-mcp/server.mjs',import.meta.url))];
  await writeFile(configPath,JSON.stringify({mcp:{'omjb-evidence':{type:'local',enabled:true,command,environment:{OMJB_DB_PATH:''}}}}));
  const evidence=new EvidenceMcpClient({configPath});
  const mcpToken=randomBytes(32).toString('hex');
  const server=await createDashboardServer(state,{workspace:state,mcpToken,evidenceMcp:evidence});
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await evidence.stop();
    await rm(state,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const bearer={authorization:'Bearer '+mcpToken};
  const session=await (await fetch(origin+'/api/session')).json();
  const browser={origin,'x-omh-csrf':session.csrf};
  function post(method,params={},headers=bearer,id=1){
    return fetch(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json',...headers},
      body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
  }
  const tokenURL=origin+'/api/mcp/client-token';
  assert.equal((await fetch(tokenURL,{method:'POST'})).status,403);
  const issued=await (await fetch(tokenURL,{method:'POST',headers:browser})).json();
  const plugin={authorization:'Bearer '+issued.token};
  assert.equal((await post('tools/list',{},plugin)).status,200);
  await fetch(tokenURL,{method:'DELETE',headers:browser});
  assert.equal((await post('tools/list',{},plugin)).status,401);
  assert.equal((await post('tools/list',{},{})).status,401);
  assert.equal((await post('tools/list',{},{...bearer,origin:'https://foreign.invalid'})).status,403);
  assert.equal((await (await post('initialize')).json()).result.serverInfo.name,'omh-runtime');
  assert.equal((await post('notifications/initialized',{},browser,null).then(r=>r.status)),400);
  const note=await fetch(origin+'/mcp',{method:'POST',headers:{...bearer,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});
  assert.equal(note.status,202);
  const call=async(name,args)=> (await (await post('tools/call',{name,arguments:args},browser)).json()).result;
  assert.equal((await call('omh_queue_read',{path:'README.md'})).isError,false);
  assert.deepEqual(JSON.parse((await call('omh_status',{})).content[0].text),{queued:1,taskCount:1});
  assert.equal((await call('omjb_status',{})).isError,true);
  assert.equal((await evidence.start()).connected,true);
  const tools=(await (await post('tools/list')).json()).result.tools;
  assert.ok(tools.find(t=>t.name==='omjb_status').inputSchema);
  assert.equal(JSON.parse((await call('omjb_status',{})).content[0].text).configured,false);
  await evidence.stop();
  assert.equal((await call('omjb_status',{})).isError,true);
});
