import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceChildEnvironment} from './omjb-lifecycle.mjs';

test('native evidence subprocesses do not inherit administrator, provider or retired engine credentials',()=>{
 const parent={PATH:process.env.PATH||'/usr/bin',OMH_DASHBOARD_ADMIN_TOKEN:'fixture-admin',GEMINI_API_KEY:'fixture-provider',OPENCODE_SERVER_PASSWORD:'fixture-retired',OMJB_DB_PATH:'/fixture/evidence.db'};
 const registration={OMH_DASHBOARD_ADMIN_TOKEN:'injected-admin',GEMINI_API_KEY:'injected-provider',OPENCODE_SERVER_PASSWORD:'injected-retired',NODE_OPTIONS:'--require injected'};
 for(const platform of ['linux','win32']){
  const env=evidenceChildEnvironment(parent,registration,platform);
  for(const key of ['OMH_DASHBOARD_ADMIN_TOKEN','GEMINI_API_KEY','OPENCODE_SERVER_PASSWORD','NODE_OPTIONS'])assert.equal(Object.hasOwn(env,key),false,key);
  assert.equal(env.PATH,parent.PATH);
 }
 assert.equal(parent.OMH_DASHBOARD_ADMIN_TOKEN,'fixture-admin');
});
