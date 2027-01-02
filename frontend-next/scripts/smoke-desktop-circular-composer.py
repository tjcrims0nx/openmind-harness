"""Built native-style Chromium renderer, real local Dashboard and synthetic provider; not Electron."""
import os
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

def check(browser,url,server,width,height):
    page=browser.new_page(viewport={'width':width,'height':height},reduced_motion='reduce')
    page.add_init_script("""window.omhDesktopChat={read:()=>null,write:()=>true,
        privacy:()=>({enabled:false,revision:0,activeId:'',restoreBlocked:false,conversations:[]}),
        changePrivacy:()=>null};""")
    posts=[];external=[]
    def gate(route):
        if not route.request.url.startswith(url+'/'):
            external.append('external');route.abort()
        else:
            if route.request.method=='POST' and route.request.url==url+'/api/chat':posts.append(route.request.post_data_json)
            route.continue_()
    page.route('**/*',gate)
    try:
        page.goto(url)
        expect(page.locator('.native-design')).to_be_visible()
        page.locator('#chat-provider').select_option('ollama')
        button=lambda name:page.get_by_role('button',name=name,exact=True)
        draft=page.locator('#message');add=button('Add photos or files');send=button('Send ↑')
        picker=page.locator('.composer .composer-model');composer=page.locator('.composer')
        expect(send).to_be_disabled()
        draft.fill('Start another report');expect(send).to_be_enabled()
        mode=os.getenv('OMH_COMPOSER_VISUAL_MODE','after')
        shots=os.getenv('OMH_COMPOSER_VISUAL_SHOTS')
        if shots:
            Path(shots).mkdir(exist_ok=True,parents=True)
            page.screenshot(path=str(Path(shots)/f'desktop-{mode}-{width}x{height}.png'))
            composer.screenshot(path=str(Path(shots)/f'desktop-{mode}-{width}x{height}-crop.png'))
        if mode=='before':return
        def circle(control):
            r=control.bounding_box();assert r and 43.9<=r['width']<=44.1 and 43.9<=r['height']<=44.1,r
            assert control.evaluate("el=>getComputedStyle(el).borderRadius==='50%'")
            expect(control.locator('svg[aria-hidden=true]')).to_have_count(1)
            assert not control.inner_text().strip()
        circle(add);circle(send)
        assert page.locator('.compose-row').evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        draft.focus();page.keyboard.press('Tab');expect(add).to_be_focused()
        page.keyboard.press('Enter');menu=page.get_by_role('group',name='Add attachments');expect(menu).to_be_visible()
        for label in ('Camera','Photos','Files'):expect(menu.get_by_role('button',name=label,exact=True)).to_be_visible()
        page.keyboard.press('Escape');expect(add).to_be_focused();expect(menu).to_have_count(0)
        assert not posts
        send.click();expect(page.get_by_text('Visible before completion',exact=True)).to_be_visible()
        stop=button('Stop');circle(stop);expect(add).to_be_disabled()
        draft.fill('My next question');stop.click()
        expect(page.get_by_text('Reply stopped.',exact=True)).to_be_visible()
        expect(draft).to_have_value('My next question');expect(send).to_be_enabled();expect(add).to_be_enabled()
        assert len(posts)==1
        # Finish new request through existing deterministic provider fixture.
        send.click()
        expect(page.get_by_text('Visible before completion',exact=True)).to_be_visible()
        assert posts[-1]['messages']==[{'role':'user','content':'My next question'}]
        server.stdin.write('finish\n');server.stdin.flush()
        expect(page.get_by_role('cell',name='Finished')).to_be_visible()
        assert not external
        print(f'{width}x{height} PASS: circular composer, attachment menu/focus, native-style Send/Stop/resume, no external request',flush=True)
    finally:page.close()

with TemporaryDirectory() as state,sync_playwright() as pw:
    with Popen(['node',Path(__file__).with_name('stream-fixture.mjs'),state],stdin=PIPE,stdout=PIPE,text=True) as server:
        try:
            url=server.stdout.readline().strip();assert url.startswith('http://127.0.0.1:')
            b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM'))
            try:
                for width,height in ((390,844),(768,1024),(1440,900)):check(b,url,server,width,height)
            finally:b.close()
        finally:server.terminate();server.wait(timeout=10)
