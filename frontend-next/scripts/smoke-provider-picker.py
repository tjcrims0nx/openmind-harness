"""Exercise built desktop OpenUI with an isolated preload fixture. No Electron or live account."""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.sync_api import sync_playwright, expect

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):
        pass

def check(browser,url,provider,endpoint):
    page=browser.new_page(viewport={"width":1024,"height":768})
    page.set_default_timeout(8000)
    page.add_init_script("""
      window.calls=[];window.denials=[];
      window.omhDesktopChat={read:()=>null,write:()=>true,
        changePrivacy:(action)=>action==='new'?{privacy:window.omhDesktopChat.privacy(),snapshot:{providerId:'',draft:'',history:[]}}:null,privacy:()=>({
        enabled:true,revision:1,activeId:'a',restoreBlocked:false,
        conversations:[{id:'a',title:'Alpha chat'},{id:'b',title:'Bravo chat'}]})};
      const url='https://api.openai.com/v1/chat/completions';
      window.omhPersonalProviders={
        info:async()=>[{id:'openai',label:'OpenAI',endpoint:url,approvedEndpoints:[url],discovery:true}],
        forget:async q=>{window.calls.push(['forget',q.provider,q.handle]);return true},
        configure:async q=>{
          if(q.key==='inert-cancelled-key'){
            window.denials.push([q.provider,q.endpoint]);throw Error('Personal connection not approved.');
          }
          if(q.key==='inert-replacement-key'){
            window.calls.push(['replace',q.provider,q.endpoint]);
            return {handle:'new-'+q.provider};
          }
          window.calls.push(['configure',q.provider,q.endpoint,q.key==='inert-picker-key']);return {handle:'scope-'+q.provider}},
        discover:async q=>{window.calls.push(['discover',q.provider,q.handle]);return {models:q.handle==='new-'+q.provider?['second-only']:['first','chosen'],partial:false}},
        onDelta:()=>()=>{},send:async q=>{window.calls.push(['send',q.provider,q.handle,q.model]);return {model:q.model,text:'Picker acknowledged'}}
      };
    """)
    def gate(route):
        if not route.request.url.startswith(url+'/'):
            route.abort()
        elif '/api/' in route.request.url:
            route.fulfill(json={'providers':[]})
        else:
            route.continue_()
    page.route('**/*',gate)
    try:
        page.goto(url)
        page.get_by_role('button',name='Providers',exact=True).click()
        saved=page.get_by_role('list',name='Saved conversations')
        saved.get_by_role('button',name='Pin',exact=True).last.click()
        expect(saved.get_by_role('listitem').first).to_contain_text('Bravo chat')
        page.get_by_label('Search saved chats').fill('alPHa')
        expect(saved.get_by_role('listitem')).to_have_count(1)
        expect(saved).to_contain_text('Alpha chat')
        panel=page.locator('[aria-label="Personal provider settings"]')
        selector=panel.get_by_role('combobox',name='Personal provider',exact=True)
        expect(selector).to_have_count(1)
        selector.select_option(provider)
        expect(selector).to_have_value(provider)
        key=page.get_by_label('Personal API key',exact=True)
        if provider=='custom':
            key.fill('inert-old-key')
            page.get_by_label('HTTPS endpoint URL').fill(endpoint)
            expect(key).to_have_value('')
            key.fill('inert-cancelled-key')
            panel.get_by_role('button',name='Use key and endpoint',exact=True).click()
            expect(panel.get_by_text('Connection not saved. Confirm the approved URL and re-enter your key.',exact=True)).to_be_visible()
            expect(key).to_have_value('')
            assert page.evaluate('window.denials')==[[provider,endpoint]]
            assert page.evaluate('window.calls')==[]  # Synthetic IPC denied; no discover/send.
        key.fill('inert-picker-key')
        assert page.evaluate('window.calls')==[]
        page.get_by_role('button',name='Use key and endpoint').click()
        page.get_by_role('button',name='Choose model ·').click()
        picker=page.locator('dialog.omh-model-picker')
        picker.get_by_role('button',name='Favorite model',exact=True).last.click()
        expect(picker.locator('.model-option').first).to_contain_text('chosen')
        expect(picker.locator('.model-star').first).to_have_attribute('aria-pressed','true')
        expect(picker).to_be_visible()
        expect(picker.get_by_text('2 listed',exact=True)).to_be_visible()
        close=picker.get_by_role('button',name='Close',exact=True)
        assert close.evaluate('el=>el.offsetHeight>=44 && el.offsetWidth>=44')
        picker.get_by_label('Filter models').fill('no matching model')
        expect(picker.get_by_text('No matching models.')).to_be_visible()
        page.keyboard.press('Escape')
        expect(picker).not_to_be_visible()
        expect(page.get_by_label('Model ID',exact=True)).to_have_value('')
        page.get_by_role('button',name='Choose model ·').click()
        expect(picker).to_be_visible()
        picker.get_by_label('Filter models').fill('chos')
        expect(picker.get_by_role('button',name='first')).to_have_count(0)
        picker.get_by_role('button',name='chosen').click()
        expect(page.get_by_label('Model ID',exact=True)).to_have_value('chosen')
        page.get_by_role('button',name='Save profile for this session').click()
        page.get_by_role('button',name='Use for chat').click()
        trigger=page.locator('.compose-row #chat-model')
        expect(trigger.get_by_label('Active model',exact=True)).to_have_text('chosen')
        page.locator('#message').fill('Fixture prompt')
        assert trigger.bounding_box()['y']>=page.locator('#message').bounding_box()['y']+page.locator('#message').bounding_box()['height']
        for choice in ('first','chosen'):
            trigger.click()
            expect(picker).to_be_visible()
            expect(picker.locator('.model-star').first).to_have_attribute('aria-pressed','true')
            expect(picker.locator('.model-option').first).to_contain_text('Recent')
            if choice=='chosen' and os.environ.get('OMH_PICKER_SHOTS'):
                page.screenshot(path=str(Path(os.environ['OMH_PICKER_SHOTS'])/('Desktop-'+provider+'-favorites.png')))
            picker.get_by_role('button',name=choice,exact=True).click()
            expect(trigger).to_have_text(choice)
            expect(page.locator('#message')).to_have_value('Fixture prompt')
        if os.environ.get('OMH_PICKER_SHOTS'):
            page.screenshot(path=str(Path(os.environ['OMH_PICKER_SHOTS'])/('Desktop-'+provider+'-composer.png')))
        page.locator('button[type="submit"]').click()
        expect(page.get_by_text('Picker acknowledged',exact=True)).to_be_visible()
        assert page.evaluate('window.calls')==[['configure',provider,endpoint,True],
            ['discover',provider,'scope-'+provider],['send',provider,'scope-'+provider,'chosen']]
        page.get_by_role("button",name="Edit as draft").click()
        expect(page.locator("#message")).to_have_value("Fixture prompt")
        expect(page.get_by_role("button",name="Edit as draft")).to_be_disabled()
        assert len(page.evaluate("window.calls"))==3
        # Reconnect the same provider and URL with a separate account.
        page.get_by_role('button',name='Providers',exact=True).click()
        selector=page.get_by_role('combobox',name='Personal provider',exact=True)
        selector.select_option(provider)
        page.get_by_role('button',name='Forget key').click()
        expect(selector).to_have_value(provider)
        expect(key).to_be_visible()
        expect(page.get_by_role('button',name='Choose model ·')).to_have_count(0)
        page.get_by_text('Saved profiles · this session').click()
        profile_name=('Custom endpoint' if provider=='custom' else 'OpenAI')+' · '+endpoint
        page.get_by_role('button',name=profile_name,exact=True).click()
        expect(page.get_by_label('HTTPS endpoint URL')).to_have_value(endpoint)
        assert 'inert-picker-key' not in page.evaluate("JSON.stringify([localStorage,sessionStorage])")
        expect(key).to_have_value('')
        key.fill('inert-replacement-key')
        page.get_by_role('button',name='Use key and endpoint').click()
        page.get_by_role('button',name='Choose model ·').click()
        expect(picker).to_be_visible()
        expect(picker.get_by_label('Filter models')).to_have_value('')
        expect(picker.get_by_role('button',name='chosen')).to_have_count(0)
        expect(page.get_by_label('Model ID',exact=True)).to_have_value('')
        expect(picker.locator('.model-star')).to_have_attribute('aria-pressed','false')
        expect(picker.get_by_text('Recent',exact=True)).to_have_count(0)
        picker.get_by_role('button',name='second-only').click()
        expect(page.get_by_label('Model ID',exact=True)).to_have_value('second-only')
        assert page.evaluate('window.calls.slice(3)')==[['forget',provider,'scope-'+provider],
            ['replace',provider,endpoint],['discover',provider,'new-'+provider]]
        page.get_by_role('button',name='Return to chat').click()
        expect(page.get_by_role('group',name='Review chat recipient')).to_contain_text(endpoint)
        expect(page.locator('.composer button[type=submit]')).to_be_disabled()
        expect(page.locator('#message')).to_have_value('Fixture prompt')
        page.get_by_role('button',name='Allow for this chat').click()
        expect(page.locator('.composer button[type=submit]')).to_be_enabled()
        assert len(page.evaluate('window.calls'))==6
        print('PASS renderer discovery, explicit model, chat and account change for',provider)
    finally:
        page.close()

if __name__=='__main__':
    root=Path(__file__).resolve().parents[1]/'dist'
    with ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(root))) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM'))
            try:
                for provider,endpoint in [('openai','https://api.openai.com/v1/chat/completions'),('custom','https://api.fixture.net/team/v1')]:
                    check(browser,'http://127.0.0.1:'+str(server.server_port),provider,endpoint)
            finally:
                browser.close()
                server.shutdown()
