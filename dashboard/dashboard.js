const $ = selector => document.querySelector(selector);
const views = {
  chat: 'Chat', overview: 'Control Center', workspace: 'Workspace tools', agents: 'Agent teams', workflows: 'Workflows', tasks: 'Tasks', memory: 'Memory',
  skills: 'Skills', plugins: 'Plugins', traces: 'Trace', sandbox: 'Sandbox', schedules: 'Schedules',
  workspaces: 'Workspaces',
};
const features = {
  memory: 'Persistent context & project notes', agents: 'Roles, queues & activity',
  workflows: 'Track dependent steps', tasks: 'Inspect background jobs',
  skills: 'Review proposal status', plugins: 'Registered capabilities',
  traces: 'Execution history & events', sandbox: 'Isolated task activity',
};
const tabs = {console: 'Console', workspaces: 'Workspaces', schedules: 'Schedules', traces: 'Logs'};
const filterable = new Set(['tasks', 'workflows', 'sandbox']);
let state;
let active = 'chat';
let tab = 'console';
let query;
let refreshed;
let csrf;
let adminToken;
let actionBusy = false;
const remote = document.documentElement.dataset.omhRemote === 'true';
let webToken;
async function runtimeFetch(url,options={}){
 if(!remote)return fetch(url,options);
 if(!webToken)throw Error('Dashboard access token required. Use Connect above to enter it.');
 const response=await fetch(url,{...options,headers:{...options.headers,Authorization:'Bearer '+webToken}});
 if(response.status===401){
   webToken=undefined;
   throw Error('Dashboard token rejected. Use Connect to enter a valid token.');
 }
 return response;
}


function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '/icons.svg#' + name);
  svg.append(use);
  return svg;
}

function viewButton(view, label = views[view], description, symbol = view) {
  const button = el('button');
  button.type = 'button';
  button.dataset.view = view;
  const caption = el('span');
  caption.append(el('b', label));
  if (description) caption.append(el('small', description));
  button.append(icon(symbol), caption);
  return button;
}

const time = value => value ? new Date(value).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : '';
const date = value => value ? new Date(value).toLocaleString() : '';
const title = word => word ? word[0].toUpperCase() + word.slice(1) : '';
const row = (name, status, detail, id) => ({name, status, detail, id});
const taskCount = () => Object.values(state.counts).reduce((sum, count) => sum + count, 0);

function records(view) {
  if (!state) return [];
  if (filterable.has(view)) {
    const tasks = view === 'workflows' ? state.workflowSteps : state[view];
    return tasks.map(t => ({
      ...row(t.kind, t.blocked ? 'Blocked' : t.cancelRequestedAt && t.status === 'running' ? 'Cancelling' : title(t.status),
        [t.id, (t.attempts || 0) + ' attempts', t.dependsOn && 'Depends on ' + t.dependsOn, date(t.finishedAt || t.createdAt)].filter(Boolean).join(' · '), t.id),
      queueStatus: t.status,
      kind: t.kind,
    }));
  }
  switch (view) {
    case 'agents': return state.agents.map(a => row(a.name, a.running ? 'Running' : a.queued ? 'Queued' : 'Idle', a.running + ' running · ' + a.queued + ' queued'));
    case 'memory': return state.memory.map(n => row(n.title, n.scope, date(n.createdAt), n.id));
    case 'skills': return state.skills.map(s => ({...row(s.name, title(s.status), date(s.createdAt), s.id), governanceAction: s.status === 'pending' ? 'reject' : null, adminAction: state.adminActionsAvailable && s.status === 'pending' ? 'accept' : null}));
    case 'plugins': return state.plugins.map(p => ({...row(p.name, p.enabled ? 'Enabled' : 'Disabled', 'Version ' + p.version, p.name), governanceAction: p.enabled ? 'disable' : null, adminAction: state.adminActionsAvailable && !p.enabled ? 'enable' : null}));
    case 'schedules': return state.schedules.map(s => ({...row(s.kind, s.enabled ? 'Enabled' : 'Disabled', 'Every ' + s.everyMs / 1000 + ' s · Next ' + date(s.nextAt), s.id), governanceAction: s.enabled ? 'pause' : null, adminAction: state.adminActionsAvailable && !s.enabled ? 'resume' : null}));
    case 'traces': return state.traces.map(t => row(t.type, t.status, [date(t.at), t.kind, t.id].filter(Boolean).join(' · '), t.id));
    case 'workspaces': return state.workspaces.map(name => row(name, 'Workspace'));
    default: return [];
  }
}

function showRows(container, rows, empty) {
  container.replaceChildren();
  if (!rows.length) {
    container.append(el('p', empty, 'empty'));
    return;
  }
  const list = el('ul', undefined, 'records');
  for (const r of rows) {
    const item = el('li');
    item.append(el('b', r.name));
    if (r.status) item.append(el('span', r.status, 'status'));
    if (r.detail) item.append(el('small', r.detail));
    if (r.id && r.queueStatus === 'queued') {
      const cancel=el('button','Cancel queued task','task-action');
      cancel.type='button';cancel.dataset.action='cancel';cancel.dataset.taskId=r.id;
      cancel.disabled=actionBusy;cancel.setAttribute('aria-label','Cancel task '+r.id);
      item.append(cancel);
    } else if (r.id && r.queueStatus === 'failed' && r.kind === 'workspace.read') {
      const retry=el('button','Retry read','task-action');
      retry.type='button';retry.dataset.action='retry';retry.dataset.taskId=r.id;
      retry.disabled=actionBusy;retry.setAttribute('aria-label','Retry task '+r.id);
      item.append(retry);
    }
    const labels={pause:'Pause schedule',disable:'Disable plugin',reject:'Reject proposal',
      resume:'Resume schedule (admin)',enable:'Enable plugin (admin)',accept:'Accept proposal (admin)'};
    for(const action of [r.governanceAction,r.adminAction].filter(Boolean)){
      const control=el('button',labels[action],'task-action');
      control.type='button';control.dataset.action=action;
      control.dataset.taskId=r.id;control.disabled=actionBusy;
      control.setAttribute('aria-label',labels[action]+' '+r.name);
      item.append(control);
    }
    list.append(item);
  }
  container.append(list);
}

function renderDock() {
  const panel = $('#dock-content');
  panel.setAttribute('aria-labelledby', 'tab-' + tab);
  for (const button of $('#dock-tabs').children) {
    const selected = button.dataset.tab === tab;
    button.setAttribute('aria-selected', selected);
    button.tabIndex = selected ? 0 : -1;
  }
  if (tab === 'console') {
    panel.replaceChildren(el('span', 'omh@workspace', 'prompt'), el('span', '  ~  runtime status', 'command'),
      el('p', state ? state.agents.length + ' configured roles · ' + taskCount() + ' tasks recorded' : 'Waiting for runtime state.'),
      el('small', state ? Object.entries(state.counts).map(([status, count]) => count + ' ' + status).join(' · ') + '  │  ' + time(refreshed) : ''));
  } else showRows(panel, records(tab), 'No records in this view.');
}

function renderSearch() {
  $('#results').hidden = !query;
  if (!query) return;
  const keys = query.scope === 'all' ? Object.keys(views).filter(v => v !== 'workspace') : [query.scope];
  const rows = keys.flatMap(key => records(key)
    .filter(r => [r.name, r.status, r.detail, r.id].some(s => s?.toLowerCase().includes(query.term)))
    .map(r => ({...r, detail: [views[key], r.detail].filter(Boolean).join(' · ')})));
  showRows($('#matches'), rows, 'No matching runtime records.');
}

function statusCard(label, value, detail, tone) {
  const card = el('div', undefined, 'status-card' + (tone ? ' ' + tone : ''));
  card.append(el('span', label, 'label'));
  card.append(el('div', value, 'value'));
  if (detail) card.append(el('div', detail, 'detail'));
  return card;
}

function renderStatusCards() {
  const container = $('#status-cards');
  container.replaceChildren();
  if (!state) {
    container.append(
      statusCard('Harness', 'Offline', 'No live harness reachable.', 'offline'),
      statusCard('Worker', 'Unknown', 'Start the harness to see worker status.'),
      statusCard('Agents', '—', 'No roles loaded.'),
      statusCard('Tasks', '—', 'No tasks recorded.'),
      statusCard('Providers', '—', 'No provider status available.'),
    );
    return;
  }
  const counts = Object.entries(state.counts).filter(([, count]) => count > 0)
    .map(([status, count]) => count + ' ' + status).join(' · ') || 'No tasks';
  const providers = Array.isArray(state.providers) ? state.providers : [];
  const configured = providers.filter(p => p.status === 'configured').length;
  container.append(
    statusCard('Harness', 'Online', (state.platform?.os || 'unknown OS') + '/' + (state.platform?.arch || 'unknown') + ' · Node ' + (state.platform?.node || '?'), 'online'),
    statusCard('Worker', state.worker?.online ? 'Online' : 'Offline', state.worker?.online ? 'Daemon heartbeat current.' : 'Daemon heartbeat missing.', state.worker?.online ? 'online' : 'offline'),
    statusCard('Agents', String(state.agents.length) + ' roles', state.agents.filter(a => a.running).length + ' running · ' + state.agents.filter(a => a.queued).length + ' queued'),
    statusCard('Tasks', String(taskCount()), counts + (refreshed ? ' · Updated ' + time(refreshed) : '')),
    statusCard('Providers', configured + ' of ' + providers.length + ' configured', providers.length ? providers.filter(p => p.status === 'configured').map(p => p.id).join(', ') || 'None configured' : 'No providers registered'),
  );
}

function renderOfflineCard() {
  const card = $('#offline-card');
  card.hidden = Boolean(state);
  if (state) return;
  const steps = $('#offline-steps');
  steps.replaceChildren();
  const step = (heading, body) => {
    const div = el('div', undefined, 'offline-step');
    div.append(el('b', heading));
    const p = el('p');
    p.textContent = body;
    div.append(p);
    steps.append(div);
  };
  if (remote) {
    step('1 · Start a Linux harness', 'On the machine that runs the harness, start the live gateway and the dashboard daemon so the remote dashboard has something to connect to.');
    step('2 · Check the access token', 'The remote dashboard needs a valid access token (OMH_WEB_ACCESS_TOKEN). Enter it with Connect above, then Refresh.');
    step('3 · Refresh this page', 'Once the harness is running and the token is set, Refresh here and the status cards should turn green.');
  } else {
    step('1 · Start the harness', 'Run the runtime dashboard on this machine, then Refresh. The dashboard reads live state from the local harness.');
    step('2 · Check the port', 'If the dashboard itself loaded but state did not, the harness daemon may not be running. Restart it and try again.');
  }
}

function renderView() {
  document.body.dataset.activeView=active;
  $('#chat').hidden = active !== 'chat';
  $('#overview').hidden = active !== 'overview';
  $('#hub').hidden = active !== 'workspace';
  $('#detail').hidden = active === 'workspace' || active === 'chat' || active === 'overview';
  $('#connectors-panel').hidden = active !== 'plugins';
  document.querySelector('.dock').hidden = active === 'chat';
  $('#breadcrumb-view').textContent = views[active] || 'Chat';
  // Chat is a focused workspace; telemetry and legacy errors belong in Tools.
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', button.dataset.view === active);
  }
  if (active === 'overview') {
    renderStatusCards();
    renderOfflineCard();
  }
  if (active !== 'workspace' && active !== 'chat' && active !== 'overview') {
    $('#view-heading').textContent = views[active];
    $('#filter-label').hidden = !filterable.has(active);
    const rows = records(active).filter(r => !filterable.has(active) || $('#filter').value === 'all' || r.queueStatus === $('#filter').value);
    showRows($('#activity'), rows, 'No records match this view.');
  }
  renderSearch();
  renderDock();
}

function renderFeeds() {
  $('#agent-count').textContent = state.agents.length;
  $('#task-count').textContent = taskCount();
  $('#health-detail').textContent = state.agents.length + ' roles · ' + taskCount() + ' tasks · Worker ' + (state.worker?.online?'online':'offline') + ' · ' + (state.platform?.os || 'unknown OS') + '/' + (state.platform?.arch || 'unknown');
  const feeds = [
    ['#agent-feed', records('agents').map(r => row(title(r.name), r.status))],
    ['#task-feed', records('tasks').slice(0, 4)],
    ['#trace-feed', state.traces.slice(0, 4).map(t => row(t.type, time(t.at)))],
  ];
  for (const [selector, rows] of feeds) {
    const feed = $(selector);
    feed.replaceChildren();
    if (!rows.length) feed.append(el('p', 'No activity recorded.', 'empty'));
    for (const r of rows) {
      const item = el('div', undefined, 'feed-row');
      item.append(el('span', r.name), el('small', r.status));
      feed.append(item);
    }
  }
}

function toggleMenu(open) {
  $('#menu').setAttribute('aria-expanded', open);
  document.body.classList.toggle('menu-open', open);
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-view]');
  if (!button) return;
  active = button.dataset.view;
  $('#filter').value = 'all';
  toggleMenu(false);
  renderView();
  if (active !== 'workspace' && active !== 'chat' && active !== 'overview') $('#view-heading').focus({preventScroll: true});
});
document.addEventListener('click', async event => {
  const button=event.target.closest('button[data-action][data-task-id]');
  if(!button || actionBusy)return;
  const action=button.dataset.action;
  if(!['cancel','retry','pause','disable','reject','resume','enable','accept'].includes(action))return;
  const confirmations={
    cancel:'Cancel this queued task?',
    retry:'Retry this failed read-only task?',
    pause:'Pause this schedule? Already queued tasks will not be cancelled.',
    disable:'Disable this plugin?',
    reject:'Reject this skill proposal?',
    resume:'Resume this schedule with a new next-run time?',
    enable:'Enable this plugin manifest?',
    accept:'Accept and publish this skill proposal?'
  };
  if(!confirm(confirmations[action]))return;
  const privileged=['resume','enable','accept'].includes(action);
  if(privileged&&!adminToken){
    adminToken=prompt('Enter the administrator token configured for this local OMH dashboard:') || undefined;
    if(!adminToken)return;
  }
  actionBusy=true;
  button.disabled=true;
  try {
    if(!remote&&!csrf){
      const session=await fetch('/api/session',{signal:AbortSignal.timeout(10000)});
      if(!session.ok)throw Error('Dashboard session unavailable');
      csrf=(await session.json()).csrf;
    }
    const endpoint={
      cancel:'/api/tasks/cancel',retry:'/api/tasks/retry',
      pause:'/api/schedules/pause',disable:'/api/plugins/disable',reject:'/api/skills/reject',
      resume:'/api/schedules/resume',enable:'/api/plugins/enable',accept:'/api/skills/accept'
    }[action];
    const payload=['disable','enable'].includes(action)?{name:button.dataset.taskId}:{id:button.dataset.taskId};
    const response=await runtimeFetch(remote?'/api/actions':endpoint,{
      method:'POST',
      headers:remote?{'Content-Type':'application/json'}:{'Content-Type':'application/json','X-OMH-CSRF':csrf,...(privileged?{'X-OMH-Admin-Token':adminToken}:{})},
      body:JSON.stringify(remote?{action,...payload}:payload),
      signal:AbortSignal.timeout(10000),
    });
    if(!response.ok){if(privileged&&response.status===403)adminToken=undefined;throw Error((await response.text()).slice(0,160));}
    // Re-enable actions before rebuilding the records; otherwise the new
    // buttons inherit the busy state and stay disabled after the old node
    // is detached from the DOM.
    actionBusy=false;
    await load();
  }catch(error){
    $('#error').textContent='Task action failed: '+error.message;
    $('#error').hidden=false;
  }finally{actionBusy=false;button.disabled=false;}
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('menu-open')) {
    toggleMenu(false);
    $('#menu').focus();
  }
});
for (const node of document.querySelectorAll('[data-icon]')) node.replaceWith(icon(node.dataset.icon));
$('#refresh').append(icon('refresh'));
$('#menu').append(icon('menu'));
$('#menu').onclick = () => toggleMenu($('#menu').getAttribute('aria-expanded') !== 'true');
for (const [key, label] of Object.entries(views)) {
  $('#navigation').append(viewButton(key));
  if (key !== 'workspace' && key !== 'chat') $('#scope').add(new Option(label, key));
}
for (const [key, description] of Object.entries(features)) $('#tiles').append(viewButton(key, views[key], description));
$('#shortcuts').append(viewButton('chat', 'Chat', null, 'panel'), viewButton('workspace', 'Tools', null, 'workspaces'), viewButton('agents', 'Agent team'), viewButton('tasks', 'Queue', null, 'list'));
for (const [key, label] of Object.entries(tabs)) {
  const button = el('button');
  button.id = 'tab-' + key;
  button.dataset.tab = key;
  button.setAttribute('role', 'tab');
  button.setAttribute('aria-controls', 'dock-content');
  button.append(icon(key), label);
  button.onclick = () => { tab = key; renderDock(); };
  $('#dock-tabs').append(button);
}
$('#dock-tabs').onkeydown = event => {
  const keys = Object.keys(tabs);
  let index = keys.indexOf(tab);
  switch (event.key) {
    case 'ArrowLeft': index = (index + keys.length - 1) % keys.length; break;
    case 'ArrowRight': index = (index + 1) % keys.length; break;
    case 'Home': index = 0; break;
    case 'End': index = keys.length - 1; break;
    default: return;
  }
  event.preventDefault();
  const button = $('#tab-' + keys[index]);
  button.click();
  button.focus();
};
// Chat frontend sends only authenticated requests to the configured chat route.
// Provider credentials stay server-side and browser input never selects an endpoint.
let chatProviders=[];
let chatHistory=[];
let chatBusy=false;
const chatProvider=$('#chat-provider');
const chatSend=$('#chat-send');
const chatNotice=$('#chat-notice');
function selectedChatProvider(){return chatProviders.find(p=>p.id===chatProvider.value&&p.available);}
function chatReady(){return !!selectedChatProvider()&&!chatBusy;}
function renderChatControls(){
 const selected=selectedChatProvider();
 chatSend.disabled=!chatReady()||!$('#chat-input').value.trim();
 chatProvider.disabled=chatBusy;
 $('#chat-reset').disabled=chatBusy;
 $('#chat-connect').hidden=!remote || Boolean(webToken);
 $('#chat-connect').disabled=chatBusy;
 $('#chat-model').textContent=selected?selected.model:'No model connected';
 $('#chat-hint').textContent=chatBusy?'Waiting for provider response…':selected?'Enter to send · Shift+Enter for a new line':'Configure a provider key in the runtime environment';
 $('#chat-availability').textContent=selected?'Chat ready · '+selected.label:'Chat unavailable';
}
function chatMessage(role,body,providerLabel){
 const message=el('article',undefined,'chat-message '+role);
 const avatar=el('span',role==='user'?'You':'OMH','chat-avatar');
 const content=el('div',undefined,'chat-message-content');
 content.append(el('span',role==='user'?'YOU':providerLabel,'chat-message-name'),el('p',body));
 message.append(avatar,content);
 $('#chat-thread').append(message);
 $('#chat-thread').scrollTop=$('#chat-thread').scrollHeight;
}
function resetChat(){
 chatHistory=[];
 $('#chat-thread').querySelectorAll('.chat-message').forEach(node=>node.remove());
 $('#chat-welcome').hidden=false;
 $('#chat-input').value='';
 chatNotice.textContent=selectedChatProvider()?'Chat ready. Messages are kept only in this tab.':'Select a configured provider to chat.';
 chatNotice.dataset.severity='info';
 renderChatControls();
}
async function loadChatProviders(){
 try {
  const response=await runtimeFetch('/api/chat',{signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error('Provider configuration unavailable (HTTP '+response.status+')');
  const payload=await response.json();
  chatProviders=Array.isArray(payload.providers)?payload.providers:[];
  chatProvider.replaceChildren(new Option('Choose provider',''));
  for(const provider of chatProviders){
   const option=new Option(provider.label+(provider.available?'':' · not configured'),provider.id);
   option.disabled=!provider.available;
   chatProvider.add(option);
  }
  const first=chatProviders.find(p=>p.available);
  if(first)chatProvider.value=first.id;
  chatNotice.textContent=first?'Chat ready. Choose a model and send a message.':'No provider API keys configured in the runtime environment. Add a server-side provider key to enable chat.';
  chatNotice.dataset.severity='info';
 }catch(error){
  chatNotice.textContent=error.message.includes('Dashboard access token')?'Enter the dashboard access token with Connect to see available providers.':'Chat unavailable: '+error.message;
  chatNotice.dataset.severity='warning';
  chatProvider.replaceChildren(new Option('Unable to load providers',''));
 }
 renderChatControls();
}
$('#chat-input').addEventListener('input',renderChatControls);
chatProvider.onchange=resetChat;
$('#chat-reset').onclick=resetChat;
$('#chat-connect').onclick=()=>{
 const token=prompt('Enter the OMH dashboard access token (not a provider API key):');
 if(!token)return;
 webToken=token.trim();
 chatProviders=[];
 chatNotice.textContent='Checking provider access…';
 chatNotice.dataset.severity='info';
 void loadChatProviders();
 void load();
};

for(const suggestion of document.querySelectorAll('[data-chat-suggestion]')){
 suggestion.addEventListener('click',()=>{
  $('#chat-input').value=suggestion.dataset.chatSuggestion;
  $('#chat-input').focus();
  renderChatControls();
 });
}
$('#chat-open-tools').onclick=()=>{active='workspace';renderView();};
$('#chat-form').onsubmit=async event=>{
 event.preventDefault();
 if(!chatReady())return;
 const content=$('#chat-input').value.trim();
 if(!content)return;
 const provider=selectedChatProvider();
 if(!remote&&!csrf){
  try {
   const session=await fetch('/api/session',{signal:AbortSignal.timeout(10000)});
   if(!session.ok)throw Error('Local chat session unavailable');
   csrf=(await session.json()).csrf;
  }catch(error){
   chatNotice.textContent=error.message;
   chatNotice.dataset.severity='warning';
   return;
  }
 }
 const pending=[...chatHistory,{role:'user',content}].slice(-16);
 chatBusy=true;
 renderChatControls();
 try{
  const response=await runtimeFetch('/api/chat',{
   method:'POST',
   headers:{'Content-Type':'application/json',...(!remote?{'X-OMH-CSRF':csrf}:{})},
   body:JSON.stringify({provider:provider.id,messages:pending}),
   signal:AbortSignal.timeout(30000)
  });
  const payload=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(payload.error||('Provider request failed (HTTP '+response.status+')'));
  if(typeof payload.text!=='string'||!payload.text.trim())throw Error('Provider returned no message');
  $('#chat-welcome').hidden=true;
  chatMessage('user',content,provider.label);
  chatMessage('assistant',payload.text,provider.label);
  chatHistory=[...pending,{role:'assistant',content:payload.text}].slice(-14);
  $('#chat-input').value='';
  chatNotice.textContent='Response from '+provider.label+' · '+(payload.model||provider.model);
  chatNotice.dataset.severity='info';
 }catch(error){
  chatNotice.textContent=error.message;
  chatNotice.dataset.severity='warning';
 }finally{chatBusy=false;renderChatControls();}
};
$('#chat-input').addEventListener('keydown',event=>{
 if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){
  event.preventDefault();
  $('#chat-form').requestSubmit();
 }
});
loadChatProviders();
$('#filter').onchange = renderView;
$('#search-form').onsubmit = event => {
  event.preventDefault();
  query = {term: $('#search').value.trim().toLowerCase(), scope: $('#scope').value};
  renderSearch();
};
$('#scope').onchange = () => { if (query) $('#search-form').requestSubmit(); };
$('#clear').onclick = () => {
  query = undefined;
  $('#search').value = '';
  renderSearch();
  $('#search').focus();
};

async function load() {
  $('#refresh').disabled = true;
  try {
    const response = await runtimeFetch('/api/state', {signal: AbortSignal.timeout(10000)});
    if (!response.ok) throw Error('State unavailable');
    state = await response.json();
    refreshed = Date.now();
    renderFeeds();
    renderView();
    $('#connection').textContent = 'Connected';
    // Provider chat connectivity is independent from worker telemetry.
    document.body.dataset.online = 'true';
    // A quarantined store starts empty, so a Connected dashboard with an
    // empty queue must not look healthy: show the recovery warning.
    if (state.recovery && state.recovery.warning) {
      $('#health-title').textContent = 'Harness online — state recovered';
      $('#error').textContent = state.recovery.warning;
      $('#error').hidden = false;
    } else {
      $('#health-title').textContent = 'Harness online';
      $('#error').hidden = true;
    }
  } catch (error) {
    $('#connection').textContent = 'Offline';
    // A disconnected worker must not hide an available hosted chat provider.
    $('#health-title').textContent = 'Harness offline';
    document.body.dataset.online = 'false';
    $('#error').textContent = remote ? ('Remote runtime unavailable: '+error.message) : (state ? 'Refresh failed. Showing the last snapshot. Use Refresh to retry.' : 'Runtime state unavailable. Use Refresh to retry.');
    $('#error').hidden = false;
  } finally {
    $('#refresh').disabled = false;
  }
}
$('#refresh').onclick = load;
renderView();
load();


async function loadConnectorStatuses(){
 const target=document.querySelector('#connector-list');
 if(!target||remote){if(target)target.textContent='Provider verification is available only on the local harness.';return;}
 try{
  const response=await runtimeFetch('/api/connectors');
  if(!response.ok)throw Error('Provider status unavailable');
  const data=await response.json();
  target.replaceChildren();
  for(const provider of data.providers){
   const line=document.createElement('div');
   line.className='connector-row';
   const name=document.createElement('strong');name.textContent=provider.id;
   const status=document.createElement('span');status.textContent=provider.status;
   const button=document.createElement('button');button.type='button';button.textContent='Verify';button.disabled=provider.status!=='configured'||provider.id==='custom';
   button.addEventListener('click',async()=>{
    button.disabled=true;status.textContent='Verifying…';
    try{
     if(!csrf){const session=await runtimeFetch('/api/session');if(!session.ok)throw Error('Session unavailable');csrf=(await session.json()).csrf;}
     if(!adminToken)adminToken=prompt('Enter local dashboard administrator token:')||undefined;
     if(!adminToken)throw Error('Administrator token required');
     const result=await runtimeFetch('/api/connectors/verify',{method:'POST',headers:{'Content-Type':'application/json','X-OMH-CSRF':csrf,'X-OMH-Admin-Token':adminToken},body:JSON.stringify({id:provider.id})});
     if(!result.ok)throw Error(result.status===403?'Not authorized':'Verification request failed');
     status.textContent=(await result.json()).status;
    }catch(e){status.textContent=e.message;}finally{button.disabled=false;}
   });
   line.append(name,status,button);target.append(line);
  }
 }catch(e){target.textContent=e.message;}
}
loadConnectorStatuses();
