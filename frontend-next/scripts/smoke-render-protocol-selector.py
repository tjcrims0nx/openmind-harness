"""Local-only UI acceptance for the ordinary Anthropic Messages selector.
The browser contacts only the loopback Render server. Its upstream is an inert
injected fetch fixture, not an external provider account.
"""
import json, os, socket, subprocess, time, urllib.request
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[2]
SERVER=r"""
import assert from 'node:assert/strict';
import {createDemoServer} from './scripts/omh-render-demo-server.mjs';
const {PORT}=process.env;
const server=await createDemoServer({fetcher:async(url,init)=>{
 const body=JSON.parse(init.body), key=init.headers['x-api-key'];
 assert.equal(url,'https://api.anthropic.com/v1/messages');
 assert.equal(init.headers['anthropic-version'],'2023-06-01');
 assert.equal(init.redirect,'error');
 assert.deepEqual(Object.keys(init.headers).sort(),['Content-Type','anthropic-version','x-api-key']);
 assert.equal(body.stream,true);
 assert.equal(body.max_tokens,1024);
 const custom=key==='inert-custom-anthropic-key';
 assert.ok(custom||key==='inert-named-anthropic-key');
 assert.equal(body.model,custom?'claude-sonnet-4-6':'claude-haiku-4-5');
 assert.deepEqual(body.messages,[{role:'user',content:custom?'Custom fixture prompt':'Named fixture prompt'}]);
 const event=value=>'data: '+JSON.stringify(value)+'\n\n';
 return new Response(event({type:'content_block_delta',delta:{text:custom?'Custom fixture answer':'Named fixture answer'}})+event({type:'message_stop'}));
}});
server.listen(Number(PORT),'127.0.0.1');
"""

def run_layout(browser,url,width,height):
    page=browser.new_page(viewport={"width":width,"height":height},reduced_motion="reduce")
    posts=[];external=[]
    def route_request(route):
        request=route.request
        if not request.url.startswith(url+"/"):
            external.append(request.url);route.abort();return
        if request.method=="POST":
            assert request.url==url+"/api/chat"
            posts.append((request.all_headers(),request.post_data_json))
        route.continue_()
    page.route("**/*",route_request)
    try:
        page.goto(url)
        settings=page.get_by_role("button",name="Settings",exact=True)
        settings.click()
        launcher=page.get_by_role("button",name="Custom endpoint",exact=True)
        launcher.click()
        modal=page.get_by_role("dialog",name="Custom endpoint")
        protocol=modal.get_by_label("API protocol")
        endpoint=modal.get_by_label("HTTPS endpoint URL")
        model=modal.get_by_label("Model ID")
        key=modal.locator("#custom-key")
        consent=modal.get_by_role("checkbox")
        activate=modal.get_by_role("button",name="Use endpoint")
        expect(protocol).to_have_value("openai")
        endpoint.fill("https://api.openai.com/v1")
        model.fill("gpt-4.1-mini")
        key.fill("inert-openai-key")
        consent.check()
        expect(activate).to_be_enabled()
        protocol.select_option("anthropic")
        expect(key).to_have_value("")
        expect(consent).not_to_be_checked()
        expect(endpoint).to_have_value("https://api.anthropic.com/v1/messages")
        expect(modal.get_by_text("Official Claude Messages API only.",exact=False)).to_be_visible()
        expect(modal.get_by_label("Anthropic API key")).to_have_attribute("type","password")
        expect(model.locator("option[value=claude-sonnet-4-6]")).to_have_text("claude-sonnet-4-6 (legacy)")
        endpoint.fill("https://unapproved.fixture.net/v1/messages")
        model.select_option("claude-sonnet-4-6")
        key.fill("inert-custom-anthropic-key")
        expect(consent).to_be_disabled()
        expect(activate).to_be_disabled()
        endpoint.fill("https://api.anthropic.com/v1")
        expect(consent).to_be_enabled()
        # Changing an address must invalidate the previous destination's credentials and consent.
        expect(key).to_have_value("")
        expect(model).to_have_value("")
        expect(consent).not_to_be_checked()
        expect(activate).to_be_disabled()
        model.select_option("claude-sonnet-4-6")
        key.fill("inert-custom-anthropic-key")
        expect(activate).to_be_disabled()
        expect(modal.get_by_text("Send requests via Render",exact=False)).to_be_visible()
        # The dialog fits small mobile and tablet screens without horizontal overflow.
        assert page.locator(".custom-provider-dialog").evaluate("d=>{const r=d.getBoundingClientRect();return r.width<=innerWidth&&r.height<=innerHeight&&d.scrollWidth<=d.clientWidth+2;}")
        consent.check()
        expect(activate).to_be_enabled()
        activate.click()
        expect(modal).not_to_be_visible()
        expect(launcher).to_be_focused()
        assert posts==[] and external==[]
        page.get_by_role("button",name="Back to chat").click()
        expect(page.locator("#chat-provider")).to_have_value("custom-compatible")
        expect(page.locator("#chat-model").get_by_text("Anthropic · via Render",exact=True)).to_be_visible()
        draft=page.get_by_role("textbox",name="Send a message")
        draft.fill("Custom fixture prompt")
        page.get_by_role("button",name="Send").click()
        expect(page.get_by_text("Custom fixture answer",exact=True)).to_be_visible(timeout=10000)
        assert len(posts)==1 and not external
        header,body=posts[0]
        assert header["authorization"]=="Bearer inert-custom-anthropic-key"
        assert body=={"provider":"custom-anthropic-messages","model":"claude-sonnet-4-6","messages":[{"role":"user","content":"Custom fixture prompt"}]}
        assert page.evaluate("k=>!JSON.stringify([localStorage,sessionStorage]).includes(k)","inert-custom-anthropic-key")
        # Reopen and switch back: protocol edits clear draft key, consent, and do not send.
        settings.click();launcher.click()
        expect(protocol).to_have_value("anthropic")
        expect(key).to_have_value("")
        key.fill("inert-edit-key");consent.check();protocol.select_option("openai")
        expect(key).to_have_value("");expect(consent).not_to_be_checked()
        modal.get_by_role("button",name="Cancel").click()
        page.locator("#web-key-provider").select_option("anthropic")
        page.get_by_label("Provider API key",exact=True).fill("inert-named-anthropic-key")
        page.get_by_role("button",name="Use provider").click()
        page.get_by_role("button",name="Back to chat").click()
        expect(page.locator("#chat-provider")).to_have_value("anthropic")
        expect(page.locator("#chat-provider option[value=custom-compatible]")).to_have_count(0)
        expect(draft).to_have_value("")
        draft.fill("Named fixture prompt")
        page.get_by_role("button",name="Send").click()
        expect(page.get_by_text("Named fixture answer",exact=True)).to_be_visible(timeout=10000)
        assert len(posts)==2 and not external
        header,body=posts[1]
        assert header["authorization"]=="Bearer inert-named-anthropic-key"
        assert body=={"provider":"anthropic","model":"claude-haiku-4-5","messages":[{"role":"user","content":"Named fixture prompt"}]}
        page.reload()
        expect(page.locator("#chat-provider option[value=custom-compatible]")).to_have_count(0)
        expect(draft).to_have_value("")
        assert page.evaluate("()=>!JSON.stringify([localStorage,sessionStorage]).includes('inert-')")
        assert len(posts)==2 and not external
        print(f"{width}x{height} PASS: protocol selection, destination, key and consent reset, official fixed Render adapter, named Anthropic, ephemeral state; no external provider traffic")
    finally:
        page.close()

def main():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    url=f"http://127.0.0.1:{port}"
    proc=subprocess.Popen(["node","--input-type=module","-e",SERVER],cwd=ROOT,env={"PATH":os.environ["PATH"],"PORT":str(port),"OMH_DEMO_ORIGIN":url,"OMH_PUBLIC_BYOK":"1","OMH_PUBLIC_GEMINI":"1","GEMINI_API_KEY":"inert-shared-key","OMH_CHAT_GEMINI_MODEL":"gemini-fixture"})
    try:
        for _ in range(100):
            if proc.poll() is not None:raise RuntimeError("Local Render fixture failed")
            try:
                with urllib.request.urlopen(url+"/healthz",timeout=1) as res:
                    if res.status==200:break
            except OSError:time.sleep(.1)
        else:raise RuntimeError("Local health timeout")
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.getenv("CHROMIUM"))
            try:
                for size in [(320,640),(390,844),(768,1024)]:
                    run_layout(browser,url,*size)
            finally:browser.close()
    finally:
        proc.terminate();proc.wait(timeout=10)

if __name__=="__main__":main()
