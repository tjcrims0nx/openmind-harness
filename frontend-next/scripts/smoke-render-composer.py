"""Browser exercise of the compiled Render BYOK client. No live provider keys."""
import importlib.util
import os
from pathlib import Path
from playwright.sync_api import expect

spec=importlib.util.spec_from_file_location("fixture",Path(__file__).with_name("smoke-render-protocol-selector.py"))
fx=importlib.util.module_from_spec(spec)
spec.loader.exec_module(fx)
fx.SERVER=r"""
import assert from 'node:assert/strict';
import {createDemoServer} from './scripts/omh-render-demo-server.mjs';
const env={...process.env,OMH_PUBLIC_GEMINI_MODELS:'gemini-pro,gemini-flash,gemini-preview'};
const server=await createDemoServer({env,fetcher:async (url,req)=>{
 const key=req.headers['x-goog-api-key'];
 assert.ok(['inert-first-key','inert-second-key','inert-rejected-key'].includes(key));
 if(req.method==='GET'){
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100');
  if(key==='inert-rejected-key')return new Response('redacted failure',{status:401});
  const ids=key==='inert-first-key'?['gemini-flash','gemini-pro','gemini-hidden']:['gemini-preview'];
  return Response.json({models:ids.map(id=>({name:'models/'+id,supportedGenerationMethods:['generateContent']}))});
 }
 assert.equal(key,'inert-first-key');
 assert.match(url,/gemini-pro:streamGenerateContent/);
 assert.equal(JSON.parse(req.body).contents[0].parts[0].text,'hello named');
 return new Response('data: '+JSON.stringify({candidates:[{content:{parts:[{text:'Named reply'}]},finishReason:'STOP'}]})+'\n\n');
}});
server.listen(Number(process.env.PORT),'127.0.0.1');
"""

def check(browser,url,width,height):
    page=browser.new_page(viewport={"width":width,"height":height},reduced_motion="reduce")
    page.set_default_timeout(9500)
    posts=[]; direct=[]; failures=[]
    page.on('pageerror',lambda err:failures.append(str(err)))
    custom='https://api.openai.com/tenant/v1'
    def route_request(route):
        req=route.request
        if req.url.startswith(url+'/'):
            if req.method=='POST':
                posts.append((req.url,req.post_data_json))
            route.continue_()
            return
        if req.url not in [custom+'/models',custom+'/chat/completions']:
            failures.append('unexpected outbound URL')
            route.abort()
            return
        headers={'Access-Control-Allow-Origin':url,'Access-Control-Allow-Headers':'authorization, content-type','Access-Control-Allow-Methods':'GET, POST, OPTIONS'}
        if req.method=='OPTIONS':
            route.fulfill(status=204,headers=headers,body='')
            return
        assert req.all_headers()['authorization']=='Bearer inert-custom-key'
        direct.append((req.method,req.url))
        if req.method=='GET':
            assert req.url==custom+'/models' and req.post_data is None
            route.fulfill(json={'data':[{'id':'custom/unit-A'},{'id':'custom/unit-B'}]},headers=headers)
        else:
            assert req.url==custom+'/chat/completions'
            assert req.post_data_json['model']=='custom/unit-B'
            assert req.post_data_json['messages']==[{'role':'user','content':'hello custom'}]
            route.fulfill(json={'choices':[{'message':{'content':'Custom reply'}}]},headers=headers)
    page.route('**/*',route_request)
    def button(name):return page.get_by_role('button',name=name,exact=True)
    picker=page.locator('.composer .compose-row #chat-model')
    dialog=page.get_by_role('dialog',name='Choose model')
    draft=page.locator('#message')
    def configure(key):
        button('Settings').click()
        page.locator('#web-key-provider').select_option('gemini')
        page.locator('#web-provider-key').fill(key)
        button('Use provider').click()
        button('Back to chat').click()
    def capture(name):
        if os.getenv('OMH_WEB_SCREENSHOTS'):
            page.screenshot(path=str(Path(os.environ['OMH_WEB_SCREENSHOTS'])/f'{width}-{name}.png'))
    try:
        page.goto(url)
        expect(page.get_by_label('Active model')).to_have_text('gemini-fixture')
        expect(page.locator('.chat-top select')).to_have_count(0)
        expect(dialog).to_have_count(0)
        picker.click()
        expect(button('gemini-fixture')).to_be_visible()
        assert not posts and not direct
        page.keyboard.press('Escape')
        configure('inert-first-key')
        assert not posts
        picker.click()
        expect(button('gemini-pro')).to_be_visible()
        expect(button('gemini-hidden')).to_have_count(0)
        assert posts==[(url+'/api/models',{'provider':'gemini'})]
        button('Favorite gemini-pro').click()
        expect(dialog.locator('.model-list button').first).to_have_text('gemini-pro')
        dialog.get_by_label('Filter models').fill('pro')
        expect(button('gemini-flash')).to_have_count(0)
        button('gemini-pro').click()
        expect(page.get_by_label('Active model')).to_have_text('gemini-pro')
        expect(picker).to_be_focused()
        assert picker.bounding_box()['y']>=draft.bounding_box()['y']+draft.bounding_box()['height']
        assert picker.bounding_box()['width']>64 and picker.bounding_box()['x']+picker.bounding_box()['width']<=button('Send ↑').bounding_box()['x']
        capture('composer')
        draft.fill('hello named')
        picker.click()
        expect(button('gemini-flash')).to_be_visible()
        capture('models')
        button('gemini-flash').click()
        button('Cancel').click()
        page.keyboard.press('Escape')
        expect(draft).to_have_value('hello named')
        button('Send ↑').click()
        expect(page.get_by_text('Named reply',exact=True)).to_be_visible()
        assert len(posts)==3 and posts[-1][1]['model']=='gemini-pro'
        configure('inert-second-key')
        picker.click()
        expect(button('gemini-preview')).to_be_visible()
        expect(button('gemini-pro')).to_have_count(0)
        expect(dialog.locator('.model-star[aria-pressed=true]')).to_have_count(0)
        page.keyboard.press('Escape')
        configure('inert-rejected-key')
        picker.click()
        expect(dialog.get_by_role('status')).to_contain_text('rejected this key')
        expect(dialog.locator('.model-list')).to_have_count(0)
        assert 'inert-' not in dialog.inner_text()
        button('Provider settings').click()
        button('Custom endpoint').click()
        page.locator('#custom-endpoint').fill(custom)
        page.locator('#custom-model').fill('custom/unit-A')
        page.locator('#custom-key').fill('inert-custom-key')
        page.locator('#custom-consent').check()
        button('Use endpoint').click()
        button('Back to chat').click()
        assert not direct
        picker.click()
        expect(button('custom/unit-B')).to_be_visible()
        expect(dialog.get_by_text('gemini-pro')).to_have_count(0)
        button('custom/unit-B').click()
        expect(page.get_by_label('Active model')).to_have_text('custom/unit-B')
        draft.fill('hello custom')
        button('Send ↑').click()
        expect(page.get_by_text('Custom reply',exact=True)).to_be_visible()
        assert direct==[('GET',custom+'/models'),('POST',custom+'/chat/completions')]
        assert len(posts)==5 and all('custom' not in str(body) for _,body in posts)
        picker.click()
        dialog.locator('#chat-provider').select_option('hosted-gemini')
        button('gemini-fixture').click()
        button('Start new chat').click()
        expect(page.get_by_label('Active model')).to_have_text('gemini-fixture')
        expect(page.locator('#chat-provider option[value=custom-compatible]')).to_have_count(0)
        expect(page.get_by_text('Custom reply',exact=True)).to_have_count(0)
        assert not failures,failures
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        print(f'{width}x{height} PASS composer, two accounts, rejection, scoped favorites, draft, named stream, custom URI, send, shared reset')
    finally:page.close()

def run_layout(browser,url,width,height):
    check(browser,url,width,height)
    if width==768:
        check(browser,url,1280,800)

fx.run_layout=run_layout
if __name__=='__main__':fx.main()
