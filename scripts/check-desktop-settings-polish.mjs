import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
const output=join(process.env.RUNNER_TEMP,'settings-gallery');
let target;
for(let i=0;i<90&&!target;i++){
 try{target=(await (await fetch('http://127.0.0.1:9339/json/list')).json()).find(t=>t.type==='page'&&t.url.startsWith('http://127.0.0.1:'));}catch{}
 if(!target)await sleep(500);
}
if(!target)throw Error('No installed OMH window');
const ws=new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
const pending=new Map();let id=0;
ws.onmessage=({data})=>{const r=JSON.parse(data), cb=pending.get(r.id);if(cb){pending.delete(r.id);r.error?cb[1](Error(r.error.message)):cb[0](r.result);}};
const send=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++id,[resolve,reject]);ws.send(JSON.stringify({id,method,params}));});
const evalPage=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;};
try{
 await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
 for(let i=0;i<80;i++){if(await evalPage("!!document.querySelector('button[aria-label=Settings]')"))break;await sleep(500);}
 await evalPage("document.querySelector('button[aria-label=Settings]').click()");
 for(let i=0;i<40;i++){if(await evalPage("!!document.querySelector('.native-settings') && !document.body.innerText.includes('Checking sandbox availability')"))break;await sleep(500);}
 const required=['Chat privacy','Providers','Local Python analysis','Workspace','MCP'];
 const sections=await evalPage("Array.from(document.querySelectorAll('.native-settings .web-settings-inner > section'),s=>s.querySelector('h2,h3')?.textContent)");
 if(JSON.stringify(sections)!==JSON.stringify(required))throw Error('Unexpected Settings sections: '+JSON.stringify(sections));
 if(!await evalPage("!!document.querySelector('#omh-python-source')"))throw Error('Native Python controls not available');
 const checkLayout=async width=>{
  await send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
  const state=await evalPage(`(()=>{
   const m=document.querySelector('.native-settings'),t=document.querySelector('#omh-python-source'),l=t.labels[0];
   const a=t.getBoundingClientRect(),b=l.getBoundingClientRect(),f=t.form.getBoundingClientRect();
   t.focus();
   const style=getComputedStyle(t);
   return {width:innerWidth,noOverflow:m.scrollWidth<=m.clientWidth+1,stacked:a.top>=b.bottom,fullWidth:Math.abs(a.width-f.width)<=2,
     dark:style.backgroundColor==='rgb(16, 13, 23)',keyboardFocus:t===document.activeElement,
     completeProviders:[...m.querySelectorAll('.settings-providers span')].every(el=>el.scrollWidth<=el.clientWidth+1)};
  })()`);
  if(state.width!==width || Object.entries(state).some(([k,v])=>k!=='width'&&!v))throw Error('Settings layout failed: '+JSON.stringify(state));
  console.log('Settings layout passed at '+width+' px');
 };
 await checkLayout(1440);
 await checkLayout(390);
 await checkLayout(1440);
 await evalPage("document.querySelector('[data-chat-privacy=enable]').click()");
 if(!await evalPage("!!document.querySelector('[aria-label=\"Confirm chat privacy change\"]')"))throw Error('Privacy confirmation missing');
 await evalPage("Array.from(document.querySelectorAll('[aria-label=\"Confirm chat privacy change\"] button')).find(b=>b.textContent==='Cancel').click()");
 if(!await evalPage("!!document.querySelector('[data-chat-privacy=enable]') && !document.querySelector('[aria-label=\"Confirm chat privacy change\"]')"))throw Error('Privacy cancel changed state');
 for(const [label,view] of [['Open Workspace','Workspace'],['Open MCP in Plugins','Plugins']]){
  await evalPage("Array.from(document.querySelectorAll('.native-settings button')).find(b=>b.textContent==="+JSON.stringify(label)+").click()");
  if(!await evalPage("!document.querySelector('.native-settings') && Array.from(document.querySelectorAll('nav button.selected')).some(b=>b.textContent.endsWith("+JSON.stringify(view)+"))"))throw Error('Shortcut failed: '+label);
  await evalPage("document.querySelector('button[aria-label=Settings]').click()");
  for(let i=0;i<30;i++){if(await evalPage("!!document.querySelector('#omh-python-source')"))break;await sleep(150);}
 }
 await evalPage("document.querySelector('.native-settings details').open=true; document.activeElement.blur()");
 const capture=async (name,expression)=>{
  await evalPage(expression);await sleep(350);
  const shot=await send('Page.captureScreenshot',{format:'png',fromSurface:true});
  await writeFile(join(output,name+'.png'),Buffer.from(shot.data,'base64'));
 };
 const scroll=(selector)=>"(()=>{const m=document.querySelector('.native-settings');const t=document.querySelector("+JSON.stringify(selector)+");m.scrollTop+=t.getBoundingClientRect().top-m.getBoundingClientRect().top-24;})()";
 await capture('01-Chat-privacy-and-providers',"document.querySelector('.native-settings').scrollTop=0");
 await capture('02-Local-Python-and-chart-guide',scroll('section[aria-label="Local Python analysis"]'));
 await capture('03-Workspace-and-MCP',"(()=>{const m=document.querySelector('.native-settings');m.scrollTop=m.scrollHeight;})()");
 await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:false});
 await capture('04-Narrow-Python-settings',scroll('section[aria-label="Local Python analysis"]'));
 console.log('Captured Settings: '+sections.join(', '));
}finally{ws.close();}
