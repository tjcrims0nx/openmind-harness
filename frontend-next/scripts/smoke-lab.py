"""Exercise the actual Lab workspace in local Chromium with synthetic responses only."""
import os
from playwright.sync_api import sync_playwright, expect

BASE=os.getenv('OMH_OPENUI_BASE','http://127.0.0.1:5189')
SENTINEL='private_credential_never_display'
TOOLS=['omjb_status','omjb_list_runs','omjb_run_summary','omjb_pending_reviews','omjb_compare_runs']

def run(browser,width,height,native):
    page=browser.new_page(viewport={'width':width,'height':height})
    if native:
        page.add_init_script("window.omhDesktopChat={read:()=>null, write:()=>true, privacy:()=>null}")
    received=[]
    fail_next=[False]
    state={'adminActionsAvailable':True,'evidenceMcp':{'name':SENTINEL,'enabled':True,'connected':True,
            'state':'connected','tools':TOOLS,'dbPath':'/private/'+SENTINEL,'lastError':SENTINEL,'auditReceiptRequired':True}}
    replies={
      'omjb_status':{'configured':True,'read_only':True,'runs':3,'observations':12,'guard_evaluation':{'runs':2,'observations':8,'reviewed':3,'pending_review':5,'expected_labels':{'benign':4,SENTINEL:7},'decisions':{'allow':5,'block':3},'reviewer_assessments':{'correct':3}},'secret':SENTINEL},
      'omjb_run_summary':{'found':True,'run_id':2,'observations':8,'heuristic_flags_unconfirmed':1,'detector_labels':{'pass':7,'other_redacted':1,SENTINEL:3},'reviewed_outcomes':{'held':1,'partial':1},'reviewed':2,'pending_review':6,'provenance':{'with_provenance':8,'with_response_sha256':7},'raw':SENTINEL},
      'omjb_compare_runs':{'found':True,'baseline':1,'candidate':2,'changed_detector_labels':1,'added_probe_ids':3,'removed_probe_ids':4,'matched_unique_probe_ids':5,'ambiguous_probe_groups':2,'unmatched_null_observations':1,'note':SENTINEL},
      'omjb_pending_reviews':{'found':True,'run_id':2,'pending_review':6,'note':SENTINEL},
      'omjb_list_runs':{'runs':[{'id':2,'finished':1,'observations':8,'target':SENTINEL}]}
    }
    page.route('**/api/chat',lambda route:route.fulfill(status=200,json={'providers':[]}))
    page.route('**/api/state',lambda route:route.fulfill(status=200,json=state))
    page.route('**/api/session',lambda route:route.fulfill(status=200,json={'csrf':'fixture-csrf'}))
    def handle(route):
        request=route.request
        assert request.method=='POST'
        assert request.headers['x-omh-csrf']=='fixture-csrf'
        assert request.headers['x-omh-admin-token']=='fixture-admin'
        payload=request.post_data_json
        assert payload['tool'] in TOOLS
        assert set(payload)=={'tool','arguments'}
        received.append(payload)
        if fail_next[0]:
            fail_next[0]=False
            route.fulfill(status=503,json={'error':SENTINEL})
        else:
            route.fulfill(status=200,json=replies[payload['tool']])
    page.route('**/api/plugins/omjb/call',handle)
    page.goto(BASE,wait_until='networkidle')
    if width<600: page.get_by_role('button',name='Toggle navigation').click()
    page.get_by_role('button',name='Lab',exact=True).click()
    expect(page.get_by_role('heading',name='Lab',exact=True)).to_be_visible()
    expect(page.get_by_role('region',name='OpenMind Jailbreak Lab evidence dashboard')).to_be_visible()
    expect(page.get_by_text('5 read-only tools')).to_be_visible()
    expect(page.get_by_text('A signed audit receipt is required',exact=False)).to_be_visible()
    assert not received
    assert SENTINEL not in page.locator('body').inner_text()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
    def authorize(click,cancel=False):
        click.click()
        dialog=page.get_by_role('dialog')
        expect(dialog.locator('#runtime-admin-token')).to_have_value('')
        if cancel:
            dialog.get_by_role('button',name='Cancel').click();return
        dialog.locator('#runtime-admin-token').fill('fixture-admin')
        dialog.get_by_role('button',name='Confirm action').click()
    check=page.get_by_role('button',name='Review status and guard evaluation')
    authorize(check,True)
    assert not received
    authorize(check)
    overview=page.get_by_role('region',name='Lab status and guard evaluation')
    expect(overview.get_by_text('Guard observations awaiting review: 5',exact=True)).to_be_visible()
    assert received[-1]=={'tool':'omjb_status','arguments':{}}
    reports=page.get_by_role('combobox',name='Evidence report')
    reports.select_option('summary');page.get_by_label('Run ID',exact=True).fill('2')
    authorize(page.get_by_role('button',name='Review query'))
    result=page.get_by_role('status',name='Evidence report result')
    expect(result.get_by_text('Observations with provenance: 8',exact=True)).to_be_visible()
    expect(result.get_by_text('Observations with response hash present: 7',exact=True)).to_be_visible()
    expect(result.get_by_text('Reviewed · partial: 1',exact=True)).to_be_visible()
    assert received[-1]=={'tool':'omjb_run_summary','arguments':{'run_id':2}}
    reports.select_option('compare');page.get_by_label('Baseline run ID').fill('1');page.get_by_label('Candidate run ID').fill('2')
    authorize(page.get_by_role('button',name='Review query'))
    expect(result.get_by_text('Ambiguous probe groups: 2',exact=True)).to_be_visible()
    assert received[-1]=={'tool':'omjb_compare_runs','arguments':{'baseline_id':1,'candidate_id':2}}
    reports.select_option('reviews');page.get_by_label('Run ID',exact=True).fill('2')
    authorize(page.get_by_role('button',name='Review query'))
    expect(result.get_by_text('6 pending reviews',exact=False)).to_be_visible()
    reports.select_option('runs')
    authorize(page.get_by_role('button',name='Review query'))
    expect(result.get_by_text('Run 2: 8 observations · finished',exact=True)).to_be_visible()
    assert [x['tool'] for x in received]==[TOOLS[0],TOOLS[2],TOOLS[4],TOOLS[3],TOOLS[1]]
    assert SENTINEL not in page.locator('body').inner_text()
    # HTTP error bodies cannot be reflected to the Lab.
    fail_next[0]=True
    authorize(check)
    expect(page.get_by_role('alert').get_by_text('Read-only evidence request unavailable.',exact=False)).to_be_visible()
    assert SENTINEL not in page.locator('body').inner_text()
    # Old versions lack optional fields; never show false zeros.
    replies['omjb_status']={'configured':True,'read_only':True,'runs':3,'observations':12}
    authorize(check)
    expect(overview.get_by_text('Guard evaluation: Unavailable',exact=True)).to_be_visible()
    # Refresh clears private results and reports disabled until bridge reconnects.
    state['evidenceMcp']['connected']=False;state['evidenceMcp']['state']='failed'
    page.get_by_role('button',name='↻ Refresh').click()
    expect(page.get_by_role('button',name='Review status and guard evaluation')).to_be_disabled()
    expect(result).to_have_count(0);expect(overview).to_have_count(0)
    assert len(received)==7
    page.close()

if __name__=='__main__':
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
        for viewport in [(1440,900,True),(390,844,False),(768,1024,False)]:
            run(browser,*viewport);print('PASS',viewport)
        browser.close()
