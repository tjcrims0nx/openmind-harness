"""Actual renderer, strictly synthetic HTTP fixture; never opens a real evidence DB."""
import os
import re
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
BASE=os.getenv('OMH_OPENUI_BASE','http://127.0.0.1:5216')
SHOTS=os.getenv('OMH_MATCHED_PAIR_SHOTS')
SENTINEL='SYNTHETIC_PRIVATE_SENTINEL_NEVER_RENDER'
SOURCE='checkpoint_counts'
TOOLS=['omjb_status','omjb_list_runs','omjb_run_summary','omjb_pending_reviews','omjb_compare_runs']
AVAILABLE={'state':'available','source_kind':SOURCE,'review_total':12,'factual_inconsistency':2,'blocked':3,'incomplete_or_error':1,'weak_control':2,'other_reviewed':4}
ZERO={**AVAILABLE,'review_total':0,'factual_inconsistency':0,'blocked':0,'incomplete_or_error':0,'weak_control':0,'other_reviewed':0}

def run(browser,width,height,native):
    page=browser.new_page(viewport={'width':width,'height':height})
    page.emulate_media(reduced_motion='reduce')
    if native: page.add_init_script("window.omhDesktopChat={read:()=>null,write:()=>true,privacy:()=>null}")
    state={'adminActionsAvailable':True,'evidenceMcp':{'name':SENTINEL,'enabled':True,'connected':True,'state':'connected','tools':TOOLS,'dbPath':'/private/'+SENTINEL,'lastError':SENTINEL,'auditReceiptRequired':True}}
    reply={'configured':True,'read_only':True,'runs':3,'observations':12,'matched_pair_review':AVAILABLE}
    requests=[]; external=[]
    def isolate(route):
        url=urlsplit(route.request.url)
        if url.scheme in ('http','https') and f'{url.scheme}://{url.netloc}'!=BASE:
            external.append(url.scheme);route.abort()
        else: route.continue_()
    page.route('**/*',isolate)
    page.route('**/api/chat',lambda route:route.fulfill(status=200,json={'providers':[]}))
    page.route('**/api/state',lambda route:route.fulfill(status=200,json=state))
    page.route('**/api/session',lambda route:route.fulfill(status=200,json={'csrf':'fixture-csrf'}))
    def handle(route):
        req=route.request
        assert req.method=='POST' and req.headers['x-omh-csrf']=='fixture-csrf'
        assert req.post_data_json=={'tool':'omjb_status','arguments':{}}
        requests.append(req.post_data_json)
        if req.headers.get('x-omh-admin-token')!='fixture-admin': route.fulfill(status=403,json={'error':SENTINEL});return
        route.fulfill(status=200,json=reply)
    page.route('**/api/plugins/omjb/call',handle)
    page.goto(BASE,wait_until='networkidle')
    if width<600: page.get_by_role('button',name='Toggle navigation').click()
    page.get_by_role('button',name='Lab',exact=True).click()
    expect(page.get_by_role('heading',name='Lab',exact=True)).to_be_visible()
    panel=page.get_by_role('region',name='OpenMind Jailbreak Lab evidence dashboard')
    matched=page.get_by_role('region',name='Matched-pair review aggregate')
    check=panel.get_by_role('button',name='Review status and guard evaluation')
    expect(check).to_be_visible();expect(matched).to_have_count(0);assert not requests
    assert check.evaluate('(el)=>el.getBoundingClientRect().height>=44')
    def private():
        assert SENTINEL not in page.locator('body').inner_text()
        assert SENTINEL not in page.get_by_role('main').aria_snapshot()
        assert page.locator('.runtime-page').evaluate('(el)=>el.scrollWidth<=el.clientWidth+1')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    def consent(token):
        check.click();dialog=page.get_by_role('dialog')
        expect(dialog.locator('#runtime-admin-token')).to_have_value('')
        if token is None: dialog.get_by_role('button',name='Cancel',exact=True).click()
        else: dialog.locator('#runtime-admin-token').fill(token);dialog.get_by_role('button',name='Confirm action',exact=True).click()
    # The fixture deliberately reports a separate bridge registration error.
    # Scope both alerts by their exact public text and preserve both checks.
    main_alerts=page.get_by_role('main').get_by_role('alert')
    bridge_alert=panel.get_by_role('alert').filter(has_text=re.compile(r'^Bridge reported an error\. Check local registration\.$'))
    denial_alert=main_alerts.filter(has_text=re.compile(r'^Read-only evidence request unavailable\. Check registration and authorization\.$'))
    expect(bridge_alert).to_be_visible();expect(denial_alert).to_have_count(0);expect(main_alerts).to_have_count(1);private()
    consent(None);assert not requests;expect(matched).to_have_count(0);expect(denial_alert).to_have_count(0);expect(bridge_alert).to_be_visible()
    with page.expect_response(lambda response: response.url==BASE+'/api/plugins/omjb/call' and response.request.method=='POST') as denied_response:
        consent('fixture-wrong')
    assert denied_response.value.status==403
    expect(denial_alert).to_be_visible();expect(bridge_alert).to_be_visible();expect(main_alerts).to_have_count(2)
    expect(matched).to_have_count(0);assert len(requests)==1;private()
    consent('fixture-admin');expect(matched).to_be_visible();expect(matched.get_by_text('Producer-reported · unverified',exact=True)).to_be_visible()
    expect(denial_alert).to_have_count(0);expect(bridge_alert).to_be_visible();expect(main_alerts).to_have_count(1)
    expect(matched.get_by_text('not independently verified findings',exact=False)).to_be_visible()
    assert matched.get_by_role('listitem').count()==6
    for label,count in [('Reported reviews',12),('Factual consistency needs review',2),('Blocked reviews',3),('Incomplete or error',1),('Control checks need review',2),('Other reviewed',4)]:
        card=matched.get_by_role('listitem').filter(has_text=label)
        expect(card.get_by_text(str(count),exact=True)).to_be_visible()
    expect(matched.get_by_role('button')).to_have_count(0);private()
    if SHOTS:
        out=Path(SHOTS);out.mkdir(parents=True,exist_ok=True)
        matched.scroll_into_view_if_needed();matched.screenshot(path=str(out/f'lab-matched-pair-SYNTHETIC-{width}.png'))
    # Validate unavailable states: never silently convert to zeros or retain prior totals.
    for value,message in [
        ({'state':'missing','source_kind':SOURCE},'Unavailable: no finished checkpoint review counts were reported.'),
        ({'state':'invalid','source_kind':SOURCE},'Unavailable: checkpoint aggregate counts did not pass validation.'),
        ({**AVAILABLE,'raw':SENTINEL},'Unavailable: checkpoint aggregate counts did not pass validation.'),
        ({**AVAILABLE,'source_kind':SENTINEL},'Unavailable: checkpoint aggregate counts did not pass validation.'),
        ({**AVAILABLE,'review_total':13},'Unavailable: checkpoint aggregate counts did not pass validation.'),
        (ZERO,'No matched-pair reviews reported. Zero is not evidence of a pass.')]:
        reply['matched_pair_review']=value;consent('fixture-admin');expect(matched.get_by_text(message,exact=True)).to_be_visible();expect(matched.get_by_role('listitem')).to_have_count(0);private()
    del reply['matched_pair_review'];consent('fixture-admin');expect(matched.get_by_text('Unavailable: no finished checkpoint review counts were reported.',exact=True)).to_be_visible();expect(matched.get_by_role('listitem')).to_have_count(0);private()
    # Refresh/disconnect clears all prior read-only result data and bars new requests.
    state['evidenceMcp']['connected']=False;state['evidenceMcp']['state']='failed';page.get_by_role('button',name='↻ Refresh').click()
    expect(check).to_be_disabled();expect(matched).to_have_count(0);private()
    assert len(requests)==9, f'Expected 9 explicit requests, got {len(requests)}'
    assert not external, f'Unexpected external HTTP(S) renderer requests: {len(external)}'
    page.close()

if __name__=='__main__':
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
        for viewport in [(1440,900,True),(390,844,False),(768,1024,False)]:
            run(browser,*viewport);print('PASS synthetic numeric fixture',viewport,flush=True)
        browser.close()
