"""Built renderer entrypoint; explicit local source and inert personal IPC fixture, no real model/network."""
import os,json
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright,expect
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*args): pass
PRELOAD="""window.checkpoints=[];window.calls=[];window.reads=0;window.stopCalls=0;
const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=function(){if(['main.ts','extra.json','cancel.ts'].includes(this.name))window.reads++;return read.call(this);};
window.omhDesktopChat={read:()=>null,write:s=>(window.checkpoints.push(s),true),privacy:()=>({enabled:true,restoreBlocked:false,revision:1,activeId:'a',conversations:[]}),changePrivacy:(action)=>({privacy:window.omhDesktopChat.privacy(),snapshot:{providerId:'',draft:'',history:[]}})};
const endpoint='https://api.openai.com/v1/chat/completions';
window.omhPersonalProviders={info:async()=>[{id:'openai',label:'OpenAI',endpoint,approvedEndpoints:[endpoint],discovery:true}],configure:async q=>({handle:'fixture-'+(q.endpoint.includes('changed.fixture')?'endpoint-two':q.key==='inert-second-key'?'account-two':'account-one')}),discover:async()=>({models:['chosen','alternate'],partial:false}),forget:async()=>true,onDelta:()=>()=>{},stop:async()=>{window.stopCalls++;window.rejectHeld?.(Error('inert stopped request'));window.rejectHeld=null;},send:async q=>{window.calls.push(q.messages);if(window.holdNext){window.holdNext=false;await new Promise((resolve,reject)=>{window.rejectHeld=reject;});}if(window.failNext){window.failNext=false;throw Error('inert failed request');}return {model:q.model,text:'export const value = 2;'};}};
"""
def check(browser,url,width,provider='openai'):
 page=browser.new_page(viewport={'width':width,'height':850},permissions=['clipboard-read','clipboard-write'])
 page.set_default_timeout(10000)
 page.add_init_script(PRELOAD)
 outbound=[]
 def gate(route):
  if not route.request.url.startswith(url+'/'):
   outbound.append(route.request.url);route.abort()
  elif '/api/chat' in route.request.url:
   if route.request.method=='GET':route.fulfill(json={'providers':[{'id':'runtime','label':'Managed fixture','model':'fixture','available':True}]})
   else:outbound.append('Unexpected managed POST');route.abort()
  elif '/api/' in route.request.url:route.abort()
  else:route.continue_()
 page.route('**/*',gate)
 try:
  page.goto(url)
  nav=page.get_by_role('navigation',name='Main navigation')
  if width<760:page.get_by_role('button',name='Toggle navigation').click()
  nav.get_by_role('button',name='Coding').click()
  workspace=page.get_by_role('main',name='Coding workspace')
  expect(workspace).to_be_visible()
  choose=workspace.get_by_label('Choose source files')
  choose.set_input_files({'name':'cancel.ts','mimeType':'text/plain','buffer':b'not imported'})
  workspace.get_by_role('button',name='Cancel import').click()
  expect(workspace.get_by_text('Selection cancelled. No content imported.')).to_be_visible()
  assert page.evaluate('window.reads')==0
  choose.set_input_files([{'name':'main.ts','mimeType':'text/plain','buffer':b'// secret-not-selected\r\nexport const value = 1;  \r\n// other-not-selected'},{'name':'extra.json','mimeType':'application/json','buffer':b'{not json'}])
  expect(workspace.get_by_role('region',name='Review file selection')).to_be_visible()
  assert page.evaluate('window.reads')==0
  workspace.get_by_label('Virtual path for main.ts').fill('../main.ts')
  workspace.get_by_role('button',name='Import selected files').click()
  expect(workspace.get_by_role('alert')).to_contain_text('Unsafe or credential-related path')
  assert page.evaluate('window.reads')==0
  workspace.get_by_label('Virtual path for main.ts').fill('src/main.ts')
  workspace.get_by_role('button',name='Import selected files').click()
  expect(workspace.get_by_role('button',name='Open src/main.ts')).to_be_visible()
  assert page.evaluate('window.reads')==2
  workspace.get_by_role('button',name='Verify snapshot').click()
  expect(workspace.get_by_role('region',name='Static verification')).to_contain_text('2 warning(s)')
  expect(workspace.get_by_role('button',name='Review selected text for chat')).to_be_disabled()
  nav.get_by_role('button',name='Chat',exact=True).click()
  page.locator('#chat-provider').select_option('runtime')
  expect(page.get_by_text('Model ready',exact=True)).to_be_visible()
  nav.get_by_role('button',name='Coding').click()
  expect(workspace.get_by_role('button',name='Review selected text for chat')).to_be_disabled()
  # Set named or custom personal model through existing UI; no provider call triggered.
  page.get_by_role('button',name='Providers',exact=True).click()
  panel=page.locator('[aria-label="Personal provider settings"]')
  panel.get_by_role('combobox',name='Personal provider',exact=True).select_option(provider)
  if provider=='custom': page.get_by_label('HTTPS endpoint URL').fill('https://initial.fixture.net/team/v1')
  page.get_by_label('Personal API key',exact=True).fill('inert-fixture-key')
  page.get_by_role('button',name='Use key and endpoint').click()
  page.get_by_role('button',name='Choose model ·').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='chosen',exact=True).click()
  page.get_by_role('button',name='Use for chat').click()
  expect(page.locator('#chat-model')).to_have_text('chosen')
  if width<760:page.get_by_role('button',name='Toggle navigation').click()
  nav.get_by_role('button',name='Coding').click()
  editor=workspace.locator('#coding-editor')
  expect(editor).to_have_value('// secret-not-selected\nexport const value = 1;  \n// other-not-selected')
  # Selection coordinates are from actual visible textarea, not raw CRLF text.
  editor.evaluate("e=>{const q='export const value = 1;  ';const i=e.value.indexOf(q);e.setSelectionRange(i,i+q.length)}")
  workspace.get_by_role('button',name='Review selected text for chat').click()
  review=workspace.get_by_role('region',name='Review source for chat')
  expected=review.locator('pre').text_content()
  # The preview must become stale if a fresh empty chat uses the same model and account.
  nav.get_by_role('button',name='Chat',exact=True).click()
  page.get_by_role('button',name='+ New',exact=True).click()
  page.locator('#chat-provider').select_option('personal:'+provider)
  expect(page.locator('#chat-model')).to_have_text('chosen')
  nav.get_by_role('button',name='Coding').click()
  expect(review.get_by_role('button',name='Add to chat draft')).to_be_disabled()
  review.get_by_role('button',name='Cancel excerpt').click()
  editor.evaluate("e=>{const q='export const value = 1;  ';const i=e.value.indexOf(q);e.setSelectionRange(i,i+q.length)}")
  workspace.get_by_role('button',name='Review selected text for chat').click()
  assert review.locator('pre').text_content()==expected
  assert expected.endswith('export const value = 1;  '),repr(expected)
  assert 'secret-not-selected' not in expected and 'other-not-selected' not in expected
  review.get_by_role('button',name='Add to chat draft').click()
  expect(page.locator('#message')).to_have_value(expected)
  for suggestion in ('Plan a project','Review some code','Explain a concept'):
   expect(page.get_by_role('button',name=suggestion,exact=True)).to_be_disabled()
  assert page.evaluate('window.calls')==[]
  assert 'export const value = 1' not in page.evaluate('JSON.stringify(window.checkpoints)')
  # Both Enter and the Send button remain blocked after recipient/model changes.
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='alternate',exact=True).click()
  expect(page.get_by_role('group',name='Source draft recipient changed')).to_be_visible()
  expect(page.locator('.composer button[type=submit]')).to_be_disabled()
  page.locator('#message').press('Enter')
  assert page.evaluate('window.calls')==[]
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='chosen',exact=True).click()
  # Actual Stop goes through existing abort/IPC path, and restores the exact bound draft.
  page.evaluate('window.holdNext=true')
  page.locator('.composer button[type=submit]').click()
  expect(page.get_by_role('button',name='Stop',exact=True)).to_be_visible()
  page.get_by_role('button',name='Stop',exact=True).click()
  expect(page.locator('#message')).to_have_value(expected)
  assert page.evaluate('window.stopCalls')==1
  assert page.evaluate('window.calls.length')==1
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='alternate',exact=True).click()
  page.locator('#message').press('Enter')
  assert page.evaluate('window.calls.length')==1
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='chosen',exact=True).click()
  # Deliberately fail the next inert request. Restored draft must remain bound.
  page.evaluate('window.failNext=true')
  page.locator('.composer button[type=submit]').click()
  expect(page.locator('#message')).to_have_value(expected)
  assert page.evaluate('window.calls.length')==2
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='alternate',exact=True).click()
  page.locator('#message').press('Enter')
  assert page.evaluate('window.calls.length')==2
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='chosen',exact=True).click()
  page.locator('.composer button[type=submit]').click()
  expect(page.get_by_text('export const value = 2;',exact=True)).to_be_visible()
  expect(page.get_by_role('button',name='Edit as draft',exact=True)).to_be_disabled()
  assert page.evaluate('window.calls.length')==3
  assert page.evaluate('window.calls[2][0].content')==expected
  assert 'export const value = 1' not in page.evaluate('JSON.stringify(window.checkpoints)')
  # The source-bearing transcript retains binding after successful replies.
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='alternate',exact=True).click()
  page.locator('#message').fill('continue')
  expect(page.locator('.composer button[type=submit]')).to_be_disabled()
  page.locator('#message').press('Enter')
  assert page.evaluate('window.calls.length')==3
  page.locator('#message').fill('')
  page.locator('#chat-model').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='chosen',exact=True).click()
  # Model reply to local snapshot is real copy/paste, never automatically applied.
  page.get_by_role('button',name='Copy reply').click()
  expect(page.get_by_text('Copied.',exact=True)).to_be_visible()
  copied=page.evaluate('navigator.clipboard.readText()')
  assert copied=='export const value = 2;'
  if width<760:page.get_by_role('button',name='Toggle navigation').click()
  nav.get_by_role('button',name='Coding').click()
  expect(editor).to_have_value('// secret-not-selected\nexport const value = 1;  \n// other-not-selected')
  editor.fill(copied)
  workspace.get_by_role('button',name='Review edit').click()
  diff=workspace.get_by_role('region',name='Review proposed edit')
  expect(diff).to_be_visible()
  assert diff.locator('pre').last.text_content()==copied
  diff.get_by_role('button',name='Cancel review').click()
  expect(diff).to_have_count(0)
  workspace.get_by_role('button',name='Review edit').click()
  diff.get_by_role('button',name='Apply reviewed edit').click()
  expect(workspace.get_by_role('status')).to_contain_text('Host files unchanged')
  expect(workspace.get_by_role('button',name='Undo last revision')).to_be_enabled()
  workspace.get_by_role('button',name='Undo last revision').click()
  expect(editor).to_have_value('// secret-not-selected\nexport const value = 1;  \n// other-not-selected')
  expect(workspace.get_by_role('region',name='Local revision and task history')).to_contain_text('Undo')
  assert 'secret-not-selected' not in page.evaluate('JSON.stringify(window.checkpoints)')
  assert 'export const value = 2' not in page.evaluate('JSON.stringify(window.checkpoints)')
  # Replace the same personal provider's account, or its custom endpoint,
  # while a source-bearing transcript exists. Generic chat review alone
  # must not unlock the independently bound source conversation.
  nav.get_by_role('button',name='Chat',exact=True).click()
  page.get_by_role('button',name='Providers',exact=True).click()
  panel=page.locator('[aria-label="Personal provider settings"]')
  panel.get_by_role('combobox',name='Personal provider',exact=True).select_option(provider)
  page.get_by_role('button',name='Forget key').click()
  if provider=='custom':
   page.get_by_label('HTTPS endpoint URL').fill('https://changed.fixture.net/team/v1')
  page.get_by_label('Personal API key',exact=True).fill('inert-second-key' if provider=='openai' else 'inert-fixture-key')
  page.get_by_role('button',name='Use key and endpoint').click()
  page.get_by_role('button',name='Choose model ·').click()
  page.locator('dialog.omh-model-picker').get_by_role('button',name='chosen',exact=True).click()
  page.get_by_role('button',name='Return to chat').click()
  expect(page.get_by_role('group',name='Source draft recipient changed')).to_be_visible()
  page.get_by_role('button',name='Allow for this chat').click()
  page.locator('#message').fill('continue after recipient changed')
  expect(page.locator('.composer button[type=submit]')).to_be_disabled()
  page.locator('#message').press('Enter')
  assert page.evaluate('window.calls.length')==3
  assert 'export const value = 1' not in page.evaluate('JSON.stringify(window.checkpoints)')
  assert 'export const value = 2' not in page.evaluate('JSON.stringify(window.checkpoints)')
  assert outbound==[],outbound
  page.reload()
  if width<760:page.get_by_role('button',name='Toggle navigation').click()
  nav.get_by_role('button',name='Coding').click()
  expect(workspace.get_by_role('button',name='Open src/main.ts')).to_have_count(0)
  print(f'PASS mounted coding flow {width}px: metadata review, CRLF excerpt, failed send/model binding, exact IPC, no checkpoint writes, copy/manual apply/cancel/undo, reset')
 finally:page.close()
if __name__=='__main__':
 root=Path(__file__).resolve().parents[1]/'dist'
 with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(root))) as server:
  Thread(target=server.serve_forever,daemon=True).start();url='http://127.0.0.1:'+str(server.server_port)
  with sync_playwright() as pw:
   browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM') or None)
   try:
    check(browser,url,1200,'openai')
    check(browser,url,1200,'custom')
    # Shared non-native renderer must not expose the local coding route.
    page=browser.new_page();page.route('**/*',lambda r:r.fulfill(json={'providers':[]}) if r.request.url==url+'/api/chat' else r.continue_() if r.request.url.startswith(url+'/') else r.abort());page.goto(url)
    expect(page.get_by_role('button',name='Coding',exact=True)).to_have_count(0);page.close()
    print('PASS non-native renderer has no local coding route')
   finally:browser.close();server.shutdown()
