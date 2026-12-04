#!/usr/bin/env node
import {createDiscovery} from '../modules/runtime-discovery.mjs';
import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {join, resolve, extname} from 'node:path';
import {isMainModule} from '../modules/main-module.mjs';
import {OMH_AGENTS} from '../modules/agent-runner.mjs';
import {PluginRegistry} from '../modules/plugin-registry.mjs';
import {SkillProposalStore} from '../modules/skill-proposals.mjs';
import {MemoryStore} from '../modules/memory.mjs';
import {Scheduler} from '../modules/scheduler.mjs';
import {TaskQueue} from '../modules/task-queue.mjs';
import {TraceJournal} from '../modules/trace-journal.mjs';
import {redact, errorDiagnostic} from '../modules/trace.mjs';
import {WorkspaceManager} from '../modules/workspaces.mjs';
import {sandboxAvailable} from '../modules/sandbox.mjs';
import {readHeartbeat} from '../modules/runtime-health.mjs';
import {listQuarantinedFiles} from '../modules/state-recovery.mjs';
import {connectorStatuses,verifyConnector} from '../modules/provider-auth.mjs';
import {handleChat} from '../lib/omh-chat.mjs';
import {EvidenceMcpClient,disabledEvidenceStatus,setEvidenceEnabled} from '../modules/omjb-lifecycle.mjs';

import {handleRPC} from './omh-mcp.mjs';

const HOST = '127.0.0.1';
const JSON_LIMIT = 4096;
function safeEqual(a,b){if(typeof a!=='string'||typeof b!=='string')return false;const first=Buffer.from(a);const second=Buffer.from(b);return first.length===second.length&&timingSafeEqual(first,second);}
async function readJson(request,limit=JSON_LIMIT){
 let size=0;const chunks=[];
 for await(const part of request){size+=part.length;if(size>limit)throw new Error('Request too large');chunks.push(part);}
 const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Object required');
 return value;
}

const ASSETS = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/dashboard.css', 'dashboard.css', 'text/css; charset=utf-8'],
  ['/app-icon.webp', 'app-icon.webp', 'image/webp'],
  ['/orbit.webp', 'orbit.webp', 'image/webp'],
  ['/orbitron.ttf', 'orbitron.ttf', 'font/ttf'],
  ['/icons.svg', 'icons.svg', 'image/svg+xml'],
  ['/dashboard.js', 'dashboard.js', 'text/javascript; charset=utf-8'],
];
// OpenUI is the primary interface; the classic dashboard stays at /classic.
// The built OpenUI (frontend-next/dist) is read at startup when present; if
// it is absent (not built yet) the classic dashboard remains the home page.
const OPENUI_DIST = new URL('../frontend-next/dist/', import.meta.url);
const OPENUI_TYPES = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.webp':'image/webp','.svg':'image/svg+xml','.png':'image/png','.json':'application/json; charset=utf-8'};
async function loadOpenUI() {
  const entries = new Map();
  let index;
  try {
    index = await readFile(new URL('index.html', OPENUI_DIST));
  } catch { return null; }
  try {
    entries.set('/OpenUI-LICENSE.txt',{type:'text/plain; charset=utf-8',body:await readFile(new URL('OpenUI-LICENSE.txt',OPENUI_DIST))});
  } catch { /* older frontend builds omit this asset */ }
  entries.set('/', {type: 'text/html; charset=utf-8', body: index});
  try {
    for (const name of await readdir(new URL('assets/', OPENUI_DIST))) {
      const type = OPENUI_TYPES[extname(name)] || 'application/octet-stream';
      entries.set(`/assets/${name}`, {type, body: await readFile(new URL(`assets/${name}`, OPENUI_DIST))});
    }
  } catch { /* assets dir optional */ }
  try {
    entries.set('/app-icon.webp', {type: 'image/webp', body: await readFile(new URL('app-icon.webp', OPENUI_DIST))});
  } catch { /* fall back to the dashboard icon below */ }
  return entries;
}
const LIMIT = 50;
const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export async function readState(state,{evidenceMcp}={}) {
  const queue = new TaskQueue(join(state, 'tasks.json'));
  const scheduler = new Scheduler(join(state, 'schedules.json'), queue);
  const memory = new MemoryStore(join(state, 'memory.json'));
  const journal = new TraceJournal(join(state, 'audit.jsonl'));
  const skillsStore = new SkillProposalStore(join(state, 'skill-proposals.json'));
  const pluginsStore = new PluginRegistry(join(state, 'plugins.json'));
  const [tasks, schedules, notes, traces, workspaces, skills, plugins] = await Promise.all([
    queue.load().then(store => store.list()),
    scheduler.load().then(store => store.list()),
    memory.load().then(store => store.list()),
    journal.read({limit: LIMIT}),
    new WorkspaceManager(join(state, 'team-workspaces')).list(),
    skillsStore.load().then(store => store.list()),
    pluginsStore.load().then(store => store.list()),
  ]);
  // Recovery is reported, not hidden: a quarantined store starts empty,
  // so an empty queue after a quarantine must not look healthy. The
  // quarantined files persist on disk, so the warning persists until the
  // operator clears or restores them. Audit degradation is reported too.
  const quarantinedOnDisk = await listQuarantinedFiles(state).catch(()=>[]);
  const quarantined = [...new Set([
    ...quarantinedOnDisk,
    ...(queue.recovered ? ['tasks.json'] : []),
    ...(scheduler.recovered ? ['schedules.json'] : []),
    ...(memory.recovered ? ['memory.json'] : []),
    ...(skillsStore.recovered ? ['skill-proposals.json'] : []),
    ...(pluginsStore.recovered ? ['plugins.json'] : []),
  ])].sort();
  const audit = journal.auditIntegrity();
  const recoveryWarnings = [];
  if (quarantined.length) recoveryWarnings.push('State recovered: '+quarantined.join(', ')+' quarantined as corrupt; that store started empty. Inspect the quarantined file before clearing it.');
  if (audit.degraded) recoveryWarnings.push('Audit integrity degraded: '+audit.skipped+' corrupt audit line(s) skipped; the lines are preserved in the journal file.');
  const recovery = {quarantined, auditDegraded: audit.degraded, auditSkipped: audit.skipped, warning: recoveryWarnings.join(' ') || null};
  const counts = {queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0};
  const agents = OMH_AGENTS.map(name => ({name, queued: 0, running: 0}));
  const byId = new Map(tasks.map(task => [task.id, task]));
  const sandbox = [];
  for (const task of tasks) {
    counts[task.status]++;
    if (task.kind === 'sandbox.exec') sandbox.push(task);
    if (task.kind === 'agent.run' && (task.status === 'queued' || task.status === 'running')) {
      const agent = agents.find(item => item.name === task.input?.agent);
      if (agent) agent[task.status]++;
    }
  }
  const taskView = ({id, kind, status, attempts, createdAt, finishedAt, cancelRequestedAt, dependsOn}) => ({
    id, kind, status, attempts, createdAt, finishedAt, cancelRequestedAt, dependsOn,
    blocked: status === 'queued' && Boolean(dependsOn) && byId.get(dependsOn)?.status !== 'completed',
  });
  return {
    version: 1,
    recovery,
    worker:await readHeartbeat(join(state,'daemon-health.json')),
    evidenceMcp:evidenceMcp?evidenceMcp.status():disabledEvidenceStatus(),
    platform: {os:process.platform,arch:process.arch,node:process.versions.node,sandboxBackendInstalled:sandboxAvailable()},
    counts,
    agents,
    tasks: tasks.slice(-LIMIT).reverse().map(taskView),
    workflowSteps: tasks.filter(task => task.dependsOn).slice(-LIMIT).reverse().map(taskView),
    skills: skills.slice(-LIMIT).reverse().map(({id, name, status, createdAt}) => ({id, name, status, createdAt})),
    plugins: plugins.slice(-LIMIT).reverse().map(({name, version, enabled}) => ({name, version, enabled})),
    sandbox: sandbox.slice(-LIMIT).reverse().map(taskView),
    schedules: schedules.slice(-LIMIT).reverse().map(({id, kind, everyMs, enabled, nextAt}) => ({
      id, kind, everyMs, enabled, nextAt,
    })),
    memory: notes.slice(-LIMIT).reverse().map(({id, scope, title, createdAt}) =>
      redact({id, scope, title, createdAt})),
    traces: traces.reverse().map(({at, type, fields}) =>
      redact({at, type, id: fields?.id, kind: fields?.kind, status: fields?.status})),
    workspaces: workspaces.sort().slice(0, LIMIT),
    // Provider list only (id + configured/disconnected + verified flag); no
    // keys or secrets. The Control Center overview shows the count here; the
    // local dashboard still verifies through /api/connectors/verify.
    providers: connectorStatuses(),
  };
}

export async function createDashboardServer(state,{discoveryToken=process.env.OMH_DISCOVERY_TOKEN,adminToken=process.env.OMH_DASHBOARD_ADMIN_TOKEN,mcpToken=process.env.OMH_MCP_TOKEN,workspace=process.env.OMH_WORKSPACE||process.cwd(),chatEnv=process.env,chatFetcher=fetch,chatEndpoints,evidenceMcp}={}) {
  if(adminToken!==undefined&&(typeof adminToken!=='string'||Buffer.byteLength(adminToken)<32))throw new Error('OMH dashboard administrator token must contain at least 32 bytes');
  const discover = createDiscovery('dashboard', discoveryToken);
  const evidence=evidenceMcp??new EvidenceMcpClient({});
  const adminEnabled=adminToken!==undefined;
  let sessionMcpToken;
  const csrf = randomBytes(32).toString('hex');
  const openui = await loadOpenUI();
  const systemPrompt = openui && await readFile(new URL('component-prompt.txt',OPENUI_DIST),'utf8').catch(()=>undefined);
  const classic = new Map(await Promise.all(ASSETS.map(async ([route, file, type]) => [
    route, {type, body: await readFile(new URL(`../dashboard/${file}`, import.meta.url))},
  ])));
  // The classic dashboard is always available at /classic (and its assets
  // keep their root paths so its absolute references still resolve).
  // OpenUI is primary when built; without a built frontend the classic
  // dashboard remains the home page.
  const assets = new Map(classic);
  assets.set('/classic', classic.get('/'));
  for (const [route, entry] of classic) {
    if (route !== '/') assets.set(`/classic${route}`, entry);
  }
  if (openui) {
    for (const [route, entry] of openui) assets.set(route, entry);
  }
  const server = createServer(async (request, response) => {
    function send(status, body, type = 'text/plain; charset=utf-8', headers = {}) {
      response.writeHead(status, {...HEADERS, ...headers, 'Content-Type': type});
      response.end(body);
    }
    if (request.headers.host !== `${HOST}:${server.address().port}` ||
        (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin' &&
         request.headers['sec-fetch-site'] !== 'none')) {
      return send(403, 'Local dashboard requests only');
    }
    if (request.url === '/api/mcp/client-token') {
      if (request.method !== 'POST' && request.method !== 'DELETE') return send(405,'Method not allowed');
      if (request.headers.origin !== `http://${HOST}:${server.address().port}` ||
          !safeEqual(request.headers['x-omh-csrf'],csrf)) return send(403,'Dashboard session required');
      sessionMcpToken = request.method === 'POST' ? randomBytes(32).toString('hex') : undefined;
      return send(200,JSON.stringify({token:sessionMcpToken ?? null}),'application/json');
    }
    if (request.url === '/mcp') {
      const origin = request.headers.origin;
      const localOrigin = `http://${HOST}:${server.address().port}`;
      if (origin !== undefined && origin !== localOrigin) return send(403, 'Origin rejected');
      if (request.method !== 'POST') return send(405, '', 'text/plain', {Allow:'POST'});
      const fromDashboard = origin === localOrigin && safeEqual(request.headers['x-omh-csrf'], csrf);
      const fromClient = (sessionMcpToken && safeEqual(request.headers.authorization,'Bearer '+sessionMcpToken)) ||
        typeof mcpToken === 'string' && Buffer.byteLength(mcpToken) >= 32 &&
        safeEqual(request.headers.authorization, 'Bearer ' + mcpToken);
      if (!fromDashboard && !fromClient) return send(401, 'MCP authorization required');
      if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json')
        return send(415, 'JSON required');
      let message;
      try { message = await readJson(request, 65536); }
      catch { return send(400, 'Invalid MCP request'); }
      if (message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
          ('id' in message && !['string','number'].includes(typeof message.id)))
        return send(400, 'Invalid JSON-RPC envelope');
      try {
        const reply = await handleRPC(message, {workspace, state, evidence});
        if (!reply) return send(202, '');
        if (reply.result?.isError) reply.result.content = redact(reply.result.content);
        return send(200, JSON.stringify(reply), 'application/json');
      } catch {
        return send(500, 'MCP request failed');
      }
    }
    if (request.url.startsWith('/api/v1/')) {
      const json = (status, data, headers) => send(status, JSON.stringify(data), 'application/json; charset=utf-8', headers);
      return discover(request, json);
    }
    if(request.url==='/api/chat'&&['GET','POST'].includes(request.method)){
      const port=server.address().port;
      if(request.method==='POST'&&(
        request.headers.origin!==`http://${HOST}:${port}`||
        !safeEqual(request.headers['x-omh-csrf'],csrf)))
       return send(403,'Chat submission not authorized');
      let body;
      if(request.method==='POST'){
       if(request.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')
        return send(415,'JSON required');
       try{body=await readJson(request,22000);}
       catch{return send(400,'Invalid chat payload');}
      }
      const adapter={
       setHeader(name,value){response.setHeader(name,value);return this;},
       status(code){response.statusCode=code;return this;},
       json(data){response.setHeader('Content-Type','application/json; charset=utf-8');response.end(JSON.stringify(data));return this;}
      };
      return handleChat({method:request.method,headers:request.headers,body},adapter,{
       streamResponse:response,systemPrompt,env:chatEnv,fetcher:chatFetcher,endpoints:chatEndpoints,accessCheck:()=>({ok:true,status:200})
      });
    }
    if(request.method==='GET'&&request.url==='/api/connectors')return send(200,JSON.stringify({providers:connectorStatuses()}),'application/json; charset=utf-8');
    if(request.method==='POST'&&request.url==='/api/connectors/verify'){
      const port=server.address().port;
      if(request.headers.origin!==`http://${HOST}:${port}`||
         !safeEqual(request.headers['x-omh-csrf'],csrf)||
         !adminEnabled||!safeEqual(request.headers['x-omh-admin-token'],adminToken)||
         request.headers['content-type']?.split(';')[0].trim()!=='application/json')
        return send(403,'Connector verification not authorized');
      try{
        const body=await readJson(request);
        if(typeof body.id!=='string'||Object.keys(body).length!==1)return send(400,'Invalid provider');
        return send(200,JSON.stringify(await verifyConnector(body.id)),'application/json; charset=utf-8');
      }catch{return send(400,'Invalid verification request');}
    }
    if (request.method === 'POST' && ['/api/tasks/cancel','/api/tasks/retry','/api/schedules/pause','/api/plugins/disable','/api/skills/reject','/api/schedules/resume','/api/plugins/enable','/api/skills/accept','/api/plugins/omjb/retry','/api/plugins/omjb/enable','/api/plugins/omjb/disable'].includes(request.url)) {
      const port=server.address().port;
      if(request.headers.origin !== `http://${HOST}:${port}` ||
         !safeEqual(request.headers['x-omh-csrf'],csrf) ||
         request.headers['content-type']?.split(';')[0].trim() !== 'application/json'){
        return send(403,'Dashboard action not authorized');
      }
      const privileged=['/api/schedules/resume','/api/plugins/enable','/api/skills/accept','/api/plugins/omjb/enable'].includes(request.url);
      if(privileged&&(!adminEnabled||!safeEqual(request.headers['x-omh-admin-token'],adminToken))){
        return send(403,'Administrator authorization required');
      }
      try{
        const body=await readJson(request);
        if(request.url==='/api/plugins/enable'){
          if(typeof body.name!=='string'||!/^[-a-z0-9.]{2,64}$/.test(body.name))return send(400,'Invalid plugin name');
          const registry=await new PluginRegistry(join(state,'plugins.json')).load();
          if(!registry.list().some(item=>item.name===body.name&&!item.enabled))return send(409,'Plugin not disabled');
          const result=await registry.enable(body.name,{approved:true});
          return send(200,JSON.stringify({name:result.name,enabled:result.enabled}),'application/json; charset=utf-8');
        }
        if(request.url==='/api/plugins/disable'){
          if(typeof body.name!=='string'||!/^[-a-z0-9.]{2,64}$/.test(body.name))return send(400,'Invalid plugin name');
          const registry=await new PluginRegistry(join(state,'plugins.json')).load();
          const plugin=registry.list().find(item=>item.name===body.name&&item.enabled===true);
          if(!plugin)return send(409,'Plugin not enabled');
          const result=await registry.disable(body.name);
          return send(200,JSON.stringify({name:result.name,enabled:result.enabled}),'application/json; charset=utf-8');
        }
        if(request.url==='/api/plugins/omjb/retry'){
          const status=await evidence.retry();
          return send(200,JSON.stringify(status),'application/json; charset=utf-8');
        }
        if(request.url==='/api/plugins/omjb/enable'){
          try{await setEvidenceEnabled(true,evidence.configPath);}
          catch(error){return send(409,errorDiagnostic(error));}
          const status=await evidence.start();
          return send(200,JSON.stringify(status),'application/json; charset=utf-8');
        }
        if(request.url==='/api/plugins/omjb/disable'){
          try{await setEvidenceEnabled(false,evidence.configPath);}
          catch(error){return send(409,errorDiagnostic(error));}
          const status=await evidence.stop();
          return send(200,JSON.stringify(status),'application/json; charset=utf-8');
        }
        if(typeof body.id!=='string'||!/^[a-f0-9-]{36}$/i.test(body.id))return send(400,'Invalid identifier');
        if(request.url==='/api/schedules/resume'){
          const queue=new TaskQueue(join(state,'tasks.json'));
          const scheduler=await new Scheduler(join(state,'schedules.json'),queue).load();
          if(!scheduler.list().some(item=>item.id===body.id&&!item.enabled))return send(409,'Schedule not paused');
          const result=await scheduler.resume(body.id);
          return send(200,JSON.stringify({id:result.id,enabled:result.enabled}),'application/json; charset=utf-8');
        }
        if(request.url==='/api/schedules/pause'){
          const queue=new TaskQueue(join(state,'tasks.json'));
          const scheduler=await new Scheduler(join(state,'schedules.json'),queue).load();
          const scheduled=scheduler.list().find(item=>item.id===body.id&&item.enabled===true);
          if(!scheduled)return send(409,'Schedule not enabled');
          const result=await scheduler.pause(body.id);
          return send(200,JSON.stringify({id:result.id,enabled:result.enabled}),'application/json; charset=utf-8');
        }
        if(request.url==='/api/skills/accept'){
          const proposals=await new SkillProposalStore(join(state,'skill-proposals.json')).load();
          if(!proposals.list('pending').some(item=>item.id===body.id))return send(409,'Proposal not pending');
          const result=await proposals.review(body.id,{decision:'accept',approved:true,root:join(resolve(workspace),'skills')});
          return send(200,JSON.stringify({id:result.id,status:result.status}),'application/json; charset=utf-8');
        }
        if(request.url==='/api/skills/reject'){
          const proposals=await new SkillProposalStore(join(state,'skill-proposals.json')).load();
          const pending=proposals.list('pending').find(item=>item.id===body.id);
          if(!pending)return send(409,'Proposal not pending');
          const result=await proposals.review(body.id,{decision:'reject',approved:true});
          return send(200,JSON.stringify({id:result.id,status:result.status}),'application/json; charset=utf-8');
        }
        const queue=await new TaskQueue(join(state,'tasks.json')).load();
        const task=queue.list().find(item=>item.id===body.id);
        if(!task)return send(404,'Task not found');
        // The dashboard is deliberately a restricted local control surface.
        // Do not grant execution privileges or re-run model-originated jobs.
        if(request.url==='/api/tasks/cancel'){
          if(task.status!=='queued')return send(409,'Only queued tasks can be cancelled here');
          const result=await queue.cancel(body.id);
          return send(200,JSON.stringify({id:result.id,status:result.status}),'application/json; charset=utf-8');
        }
        if(task.kind!=='workspace.read'||task.status!=='failed')return send(409,'Only failed read-only tasks can be retried here');
        const result=await queue.retry(body.id,{maxAttempts:3});
        return send(200,JSON.stringify({id:result.id,status:result.status}),'application/json; charset=utf-8');
      }catch(error){
        if(error instanceof SyntaxError||error.message==='Request too large'||error.message==='Object required')return send(400,'Malformed dashboard request');
        if(/Retry limit|Only failed|running task/.test(error.message))return send(409,'Task state changed or retry limit reached');
        console.error('OMH dashboard action failed:',error.code||error.name);
        return send(500,'Dashboard action failed');
      }
    }
    if (request.method !== 'GET') return send(405, 'Method not allowed');
    if (request.url === '/api/session') return send(200,JSON.stringify({csrf}), 'application/json; charset=utf-8');
    if (request.url === '/api/plugins/omjb') return send(200,JSON.stringify(evidence.status()),'application/json; charset=utf-8');
    if (request.url === '/api/state') {
      try {
        return send(200, JSON.stringify({...await readState(state,{evidenceMcp:evidence}),adminActionsAvailable:adminEnabled}), 'application/json; charset=utf-8');
      } catch (error) {
        console.error('OMH dashboard could not read runtime state:', error.code || error.name);
        return send(500, 'Runtime state could not be read.');
      }
    }
    const asset = assets.get(request.url);
    if (asset) return send(200, asset.body, asset.type);
    // Single-page-app fallback: extensionless non-API paths render the
    // OpenUI shell so its client-side routing can take over. Paths with an
    // extension (missing assets) and /api/* still 404 so a browser never
    // gets HTML for a script or a mistyped API route.
    const path = request.url.split('?')[0];
    if (openui && !path.startsWith('/api/') && !extname(path)) {
      return send(200, openui.get('/').body, 'text/html; charset=utf-8');
    }
    return send(404, 'Not found');
  });
  server.requestTimeout=10000;
  server.headersTimeout=8000;
  server.keepAliveTimeout=5000;
  server.maxHeadersCount=60;
  server.maxRequestsPerSocket=100;
  return server;
}

export async function startDashboardServer(state,{port=4177,adminToken,workspace,chatEnv,chatFetcher,chatEndpoints,evidenceMcp}={}) {
  const evidence=evidenceMcp??new EvidenceMcpClient({});
  const server=await createDashboardServer(state,{adminToken,workspace,chatEnv,chatFetcher,chatEndpoints,evidenceMcp:evidence});
  // Bind the port BEFORE starting the evidence MCP: if another OMH owns
  // the port, this call rejects and never spawns a duplicate server.
  // An occupied port is reported as a clear, actionable error (not the raw
  // Node EADDRINUSE): the operator needs the port and the remedy.
  try{
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(port,HOST,()=>{server.removeListener('error',reject);resolve();});
    });
  }catch(error){
    if(error.code==='EADDRINUSE'){
      const clear=new Error(`OMH dashboard port ${port} on ${HOST} is already in use (EADDRINUSE) by another process (possibly another OMH dashboard). Stop the other process or set OMH_DASHBOARD_PORT to a free port. No runtime state was changed.`);
      clear.code='EADDRINUSE';
      throw clear;
    }
    throw error;
  }
  // The evidence MCP starts with OMH when the operator enabled it, and
  // stops with OMH. A failed start must never prevent the dashboard itself.
  await evidence.start().catch(error=>console.error('OMH evidence MCP did not start:',errorDiagnostic(error)));
  const shutdown=async()=>{
    await evidence.stop().catch(()=>{});
    server.close(()=>process.exit(0));
    setTimeout(()=>process.exit(0),3000).unref();
  };
  process.on('SIGINT',shutdown);
  process.on('SIGTERM',shutdown);
  return {server,evidence};
}

if (isMainModule(import.meta)) {
  const workspace = resolve(process.env.OMH_WORKSPACE || process.cwd());
  const state = resolve(process.env.OMH_STATE_DIR || join(workspace, '.omh'));
  const port = Number(process.env.OMH_DASHBOARD_PORT ?? 4177);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid OMH dashboard port');
  try{
    const {server}=await startDashboardServer(state,{port});
    console.log(`OpenMind Harness dashboard at http://${HOST}:${server.address().port}`);
  }catch(error){
    // Report a startup failure cleanly: a raw stack trace hides the
    // actionable cause (notably an occupied port) from the operator.
    process.stderr.write('OMH dashboard: '+errorDiagnostic(error)+'\n');
    process.exitCode=1;
  }
}
