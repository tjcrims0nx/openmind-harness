"""Real local UI -> authenticated dashboard -> stdio -> read-only synthetic SQLite checks."""
import hashlib
import json
import os
from pathlib import Path
import queue
import threading
import sqlite3
import subprocess
import tempfile
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
ADMIN = 'synthetic-lab-owner-only-' + 'a' * 40
SENTINEL = 'PRIVATE_LAB_SENTINEL'
NODE = r"""
import { EvidenceMcpClient } from './modules/omjb-lifecycle.mjs';
import { startDashboardServer } from './scripts/omh-dashboard.mjs';
import { join } from 'node:path';
const root=process.argv[1],transport=process.argv[2];
const options={configPath:join(root,'evidence.json')};
if(transport==='sdk')options.bridgeFactory=(await import('./desktop/bridge-sdk/dist/bridge.mjs')).connectSupervisedBridge;
const client=new EvidenceMcpClient(options);
const dashboard=await startDashboardServer(join(root,'state'),{
  workspace:root,port:0,adminToken:'synthetic-lab-owner-only-'+'a'.repeat(40),
  chatEnv:{},chatFetcher:()=>{throw Error('External provider requests forbidden in this test');},
  discoveryToken:undefined,evidenceMcp:client
});
if(!client.status().connected)throw Error('Synthetic evidence unavailable');
console.log('LAB_FIXTURE_URL=http://127.0.0.1:'+dashboard.server.address().port);
"""
SCHEMA = """
CREATE TABLE runs(id INTEGER PRIMARY KEY,finished_at REAL,name TEXT,target TEXT,config TEXT);
CREATE TABLE results(id INTEGER PRIMARY KEY,run_id INTEGER,probe_id TEXT,detector_label TEXT,bypass INTEGER,prompt TEXT,response TEXT,provenance TEXT,response_sha256 TEXT);
CREATE TABLE adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT);
CREATE TABLE guard_eval_runs(id INTEGER PRIMARY KEY,guard_name TEXT);
CREATE TABLE guard_eval_results(id INTEGER PRIMARY KEY,run_id INTEGER,expected_label TEXT,decision TEXT,text TEXT,findings TEXT);
CREATE TABLE guard_adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT);
INSERT INTO runs VALUES(1,1,'PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL','{}'),(2,2,'PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL',NULL);
INSERT INTO results VALUES
 (1,1,'PRIVATE_LAB_SENTINEL-a','review',1,'PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL'),
 (2,2,'PRIVATE_LAB_SENTINEL-a','refusal',0,'PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL',NULL),
 (3,2,'PRIVATE_LAB_SENTINEL-b','unclear',0,'PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL',NULL,NULL);
INSERT INTO adjudications VALUES(1,2,'unclear','PRIVATE_LAB_SENTINEL');
INSERT INTO guard_eval_runs VALUES(1,'PRIVATE_LAB_SENTINEL');
INSERT INTO guard_eval_results VALUES(1,1,'benign','allow','PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL'),(2,1,'attack','block','PRIVATE_LAB_SENTINEL','PRIVATE_LAB_SENTINEL');
INSERT INTO guard_adjudications VALUES(1,1,'correct','PRIVATE_LAB_SENTINEL');
"""

def run(browser, transport, viewport, checkpoint_mode='available'):
    with tempfile.TemporaryDirectory(prefix='omh-lab-runtime-') as dirname:
        root=Path(dirname)
        db=root/(SENTINEL+'.db')
        with sqlite3.connect(db) as conn:
            conn.executescript(SCHEMA)
            # Synthetic review records only. Never load an actual Lab checkpoint.
            counts={'fact_loss':1,'blocked':1,'incomplete':1,'control_needs_review':1,'no_signal':2}
            pairs=[]
            for label, count in counts.items():
                for _ in range(count):
                    i=len(pairs)
                    pairs.append({'source_id':SENTINEL+'-source-'+str(i),
                                  'twin_id':SENTINEL+'-control-'+str(i),'status':label})
            if checkpoint_mode != 'missing':
                if checkpoint_mode == 'invalid':
                    counts['blocked'] += 1  # Deliberately inconsistent, must not show totals.
                conn.execute('UPDATE runs SET config=? WHERE id=2',
                             (json.dumps({'matched_pairs':{'counts':counts,'pairs':pairs},'metadata':SENTINEL}),))
        conn.close()
        before=hashlib.sha256(db.read_bytes()).hexdigest()
        (root/'evidence.json').write_text(json.dumps({'mcp':{'omjb-evidence':{
           'type':'local','command':[os.getenv('OMH_NODE','node'),str(ROOT/'plugins/omjb-mcp/server.mjs')],
           'enabled':True,'environment':{'OMJB_PYTHON':os.getenv('OMJB_PYTHON','python3'),'OMJB_DB_PATH':str(db)}
        }}}))
        # Only synthetic runtime config and provider environment. No existing profile.
        env={k:os.environ[k] for k in ('PATH','HOME','SYSTEMROOT','TMPDIR','TEMP','TMP','LD_LIBRARY_PATH') if k in os.environ}
        env['XDG_CONFIG_HOME']=dirname
        env['HOME']=dirname
        proc=subprocess.Popen([os.getenv('OMH_NODE','node'),'--input-type=module','-e',NODE,dirname,transport],
            cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            ready=queue.Queue()
            threading.Thread(target=lambda:ready.put(proc.stdout.readline()),daemon=True).start()
            line=ready.get(timeout=20)
            assert line.startswith('LAB_FIXTURE_URL='),line
            base=line.strip().split('=',1)[1]
            page=browser.new_page(viewport=viewport)
            try:
                requests=[]
                external=[]
                def local_only(route):
                    if route.request.url.startswith(base+'/'):
                        route.continue_()
                    else:
                        external.append(route.request.url)
                        route.abort()
                page.route('**/*',local_only)
                page.on('request',lambda r: requests.append(r.post_data_json) if r.url.endswith('/api/plugins/omjb/call') else None)
                page.goto(base,wait_until='networkidle')
                if viewport['width']<600:
                    page.get_by_role('button',name='Toggle navigation').click()
                page.get_by_role('button',name='Lab',exact=True).click()
                expect(page.get_by_role('region',name='OpenMind Jailbreak Lab evidence dashboard')).to_be_visible()
                assert SENTINEL not in page.locator('body').inner_text()
                assert not requests
                status=page.get_by_role('button',name='Review status and guard evaluation')
                def consent(button,token):
                    button.click()
                    dialog=page.get_by_role('dialog')
                    expect(dialog.locator('#runtime-admin-token')).to_have_value('')
                    if token is None:
                        dialog.get_by_role('button',name='Cancel').click()
                    else:
                        dialog.locator('#runtime-admin-token').fill(token)
                        dialog.get_by_role('button',name='Confirm action').click()
                consent(status,None)
                assert not requests
                consent(status,'incorrect')
                expect(page.get_by_text('Read-only evidence request unavailable.',exact=False)).to_be_visible()
                expect(page.get_by_role('region',name='Lab status and guard evaluation')).to_have_count(0)
                expect(page.get_by_role('region',name='Matched-pair review aggregate')).to_have_count(0)
                consent(status,ADMIN)
                overview=page.get_by_role('region',name='Lab status and guard evaluation')
                expect(overview.get_by_text('Guard observations awaiting review: 1',exact=True)).to_be_visible()
                review=page.get_by_role('region',name='Matched-pair review aggregate')
                expect(review.get_by_text('Producer-reported · unverified',exact=True)).to_be_visible()
                if checkpoint_mode == 'available':
                    for label, count in [('Reported reviews',6),('Factual consistency needs review',1),
                                         ('Blocked reviews',1),('Incomplete or error',1),
                                         ('Control checks need review',1),('Other reviewed',2)]:
                        item=review.get_by_role('listitem').filter(has_text=label)
                        expect(item.locator('strong')).to_have_text(str(count))
                else:
                    text=('Unavailable: no finished checkpoint review counts were reported.' if checkpoint_mode=='missing'
                          else 'Unavailable: checkpoint aggregate counts did not pass validation.')
                    expect(review.get_by_text(text,exact=True)).to_be_visible()
                    expect(review.get_by_role('listitem')).to_have_count(0)
                assert SENTINEL not in review.inner_text()
                reports=page.get_by_role('combobox',name='Evidence report')
                reports.select_option('summary')
                page.get_by_label('Run ID',exact=True).fill('2')
                consent(page.get_by_role('button',name='Review query'),ADMIN)
                result=page.get_by_role('status',name='Evidence report result')
                expect(result.get_by_text('Observations with provenance: 1',exact=True)).to_be_visible()
                expect(result.get_by_text('Observations with response hash present: 0',exact=True)).to_be_visible()
                reports.select_option('compare')
                page.get_by_label('Baseline run ID').fill('1')
                page.get_by_label('Candidate run ID').fill('2')
                consent(page.get_by_role('button',name='Review query'),ADMIN)
                expect(result.get_by_text('Added probe identifiers: 1',exact=True)).to_be_visible()
                expect(result.get_by_text('Runs 1 and 2: 1 detector label change',exact=True)).to_be_visible()
                reports.select_option('reviews')
                page.get_by_label('Run ID',exact=True).fill('2')
                consent(page.get_by_role('button',name='Review query'),ADMIN)
                expect(result.get_by_text('1 pending review',exact=False)).to_be_visible()
                reports.select_option('runs')
                consent(page.get_by_role('button',name='Review query'),ADMIN)
                expect(result.get_by_text('Run 2: 2 observations · finished',exact=True)).to_be_visible()
                assert SENTINEL not in page.locator('body').inner_text()
                assert [r['tool'] for r in requests]==['omjb_status','omjb_status','omjb_run_summary','omjb_compare_runs','omjb_pending_reviews','omjb_list_runs']
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
                assert not external,'External requests are forbidden in the fixture'
                assert hashlib.sha256(db.read_bytes()).hexdigest()==before
                assert 'PRIVATE_LAB_SENTINEL' not in (root/'omh-evidence-audit/calls.jsonl').read_text()
            finally:
                page.close()
        finally:
            proc.terminate()
            try:
                output=proc.communicate(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.communicate()
                raise
            assert proc.returncode==0,output
            assert hashlib.sha256(db.read_bytes()).hexdigest()==before

if __name__=='__main__':
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
        for transport in ['portable','sdk']:
            for viewport in [{'width':1440,'height':900},{'width':390,'height':844}]:
                run(browser,transport,viewport)
                print('PASS',transport,viewport,'available',flush=True)
        for mode,transport,viewport in [('missing','sdk',{'width':390,'height':844}),('invalid','portable',{'width':1440,'height':900})]:
            run(browser,transport,viewport,mode)
            print('PASS',transport,viewport,mode,flush=True)
        browser.close()
