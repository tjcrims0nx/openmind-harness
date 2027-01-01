"""Installed Render bundle, local-only user path: discover with personal key, select, send."""
import importlib.util, os
from pathlib import Path
from playwright.sync_api import expect

source=Path(__file__).with_name("smoke-render-protocol-selector.py")
spec=importlib.util.spec_from_file_location("local_fixture",source)
fx=importlib.util.module_from_spec(spec)
spec.loader.exec_module(fx)

fx.SERVER=r"""
import assert from 'node:assert/strict';
import {createDemoServer} from './scripts/omh-render-demo-server.mjs';
const model='gemini-ui-fixture';
const env={...process.env,OMH_PUBLIC_GEMINI_MODELS:model};
const server=await createDemoServer({env,fetcher:async (url,req)=>{
 const key=req.headers['x-goog-api-key'];
 assert.ok(['inert-visitor-ui-key','inert-delay-test-key'].includes(key));
 if(key==='inert-delay-test-key')await new Promise(r=>setTimeout(r,800));
 if(req.method==='GET'){
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100');
  return Response.json({models:[{name:'models/'+model,supportedGenerationMethods:['generateContent']}]});
 }
 assert.match(url,/gemini-ui-fixture:streamGenerateContent/);
 assert.equal(JSON.parse(req.body).contents[0].parts[0].text,'hello fixture');
 return new Response('data: '+JSON.stringify({candidates:[{content:{parts:[{text:'UI fixture reply'}]},finishReason:'STOP'}]})+'\n\n');
}});
server.listen(Number(process.env.PORT),'127.0.0.1');
"""
def check(browser,url,width,height):
    page=browser.new_page(viewport={"width":width,"height":height},reduced_motion="reduce")
    posts=[]; external=[]
    def gate(route):
        r=route.request
        if not r.url.startswith(url+"/"):
            external.append(r.url);route.abort();return
        if r.method=="POST":posts.append((r.url,r.post_data_json))
        route.continue_()
    page.route("**/*",gate)
    try:
        page.goto(url)
        page.get_by_role("button",name="Settings",exact=True).click()
        page.get_by_label("Provider",exact=True).select_option("gemini")
        key=page.get_by_label("Provider API key",exact=True)
        key.fill("inert-delay-test-key")
        with page.expect_request(lambda r:r.url==url+"/api/models"):
            page.get_by_role("button",name="Discover models").click()
        page.get_by_label("Provider",exact=True).select_option("anthropic")
        page.wait_for_timeout(1100)
        expect(page.get_by_label("Discovered models",exact=True)).to_have_count(0)
        page.get_by_label("Provider",exact=True).select_option("gemini")
        assert posts==[(url+"/api/models",{"provider":"gemini"})]
        posts.clear()
        key.fill("inert-visitor-ui-key")
        expect(page.get_by_label("Gemini model",exact=True)).to_have_value("gemini-3.5-flash-lite")
        assert not posts
        page.get_by_role("button",name="Discover models").click()
        found=page.get_by_label("Discovered models",exact=True)
        expect(found).to_be_visible()
        assert posts==[(url+"/api/models",{"provider":"gemini"})]
        found.select_option("gemini-ui-fixture")
        page.get_by_role("button",name="Use provider").click()
        page.get_by_role("button",name="Back to chat").click()
        expect(page.get_by_label("Active model")).to_have_text("gemini-ui-fixture")
        page.locator("#message").fill("hello fixture")
        page.get_by_role("button",name="Send ↑",exact=True).click()
        expect(page.get_by_text("UI fixture reply",exact=True)).to_be_visible()
        assert len(posts)==2 and posts[1][1]["model"]=="gemini-ui-fixture" and not external
        page.get_by_role("button",name="Settings",exact=True).click()
        page.get_by_role("button",name="Forget personal key").click()
        page.get_by_role("button",name="Back to chat").click()
        expect(page.locator("#chat-provider")).to_have_value("")
        assert not external and len(posts)==2
        page.get_by_role("button",name="Settings",exact=True).click()
        page.get_by_role("button",name="Custom endpoint",exact=True).click()
        modal=page.get_by_role("dialog",name="Custom endpoint")
        modal.get_by_label("HTTPS endpoint URL").fill("https://api.openai.com/v1")
        modal.get_by_label("Model ID",exact=True).fill("fixture-manual")
        modal.get_by_label("Bearer API key").fill("inert-custom-fixture-key")
        fixture_calls=[]
        def fail_catalog(route):
            fixture_calls.append((route.request.url,route.request.method))
            route.fulfill(status=503,headers={"Access-Control-Allow-Origin":url},body="fixture failure")
        page.route("https://api.openai.com/v1/models",fail_catalog)
        modal.get_by_role("button",name="Discover models").click()
        expect(modal.get_by_role("status").filter(has_text="selection has not changed")).to_be_visible()
        expect(modal.get_by_label("Model ID",exact=True)).to_have_value("fixture-manual")
        assert fixture_calls==[("https://api.openai.com/v1/models","GET")] and not external
        print(f"{width}x{height} PASS: explicit model discovery and selection, isolated key, exact-model send, no implicit fallback")
    finally:page.close()
fx.run_layout=check
if __name__=="__main__":fx.main()
