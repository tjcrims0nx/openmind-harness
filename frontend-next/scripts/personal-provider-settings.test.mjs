import test from 'node:test';
import assert from 'node:assert/strict';
import {personalId,approvedPersonalEndpoint,validPersonalModel,personalFailure} from '../src/personalProviderValidation.ts';
import {validModelId} from '../../lib/provider-config.mjs';
import {personalProviderInfo,createPersonalSession} from '../../lib/personal-provider-session.mjs';

test('personal mode has a distinct, non-secret provider selection; manual URI accepts native advertised routes',()=>{
 const providers=personalProviderInfo();
 assert.equal(providers.length,10);
 for(const p of providers){
  assert.notEqual(personalId(p.id),p.id);
  assert.equal(p.approvedEndpoints[0],p.endpoint);
  for(const url of p.approvedEndpoints)assert.equal(approvedPersonalEndpoint(p,url),true);
  assert.equal(approvedPersonalEndpoint(p,''),false);
  assert.equal(approvedPersonalEndpoint(p,'https://example.invalid/v1'),false);
 }
});

test('model field readiness matches the native provider rules',()=>{
 const names=['model','new-model-001','org/model','vendor/chat:free','', 'trailing ', ' model','two words','m\n','m'.repeat(96),'m'.repeat(97),'org//name','org/','/model',null];
 for(const p of personalProviderInfo())for(const name of names){
  const expected=validModelId(name)&&(p.id!=='gemini'||/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name));
  assert.equal(validPersonalModel(name,p.id),expected,p.id+': '+String(name));
 }
});
test('actual native 503 and 429 descriptions and ordinary HTTP status categories remain distinct',async()=>{
 const provider=personalProviderInfo().find(p=>p.id==='gemini');
 const expected={401:/401/,403:/403/,404:/404/,429:/429.*quota/i,503:/503.*later.*No automatic/i};
 for(const status of [401,403,404,429,503]){
  // Inert synthetic transport: a local Response object; no network or real credential.
  let calls=0;
  const session=createPersonalSession({confirm:async()=>true,fetcher:async()=>{calls++;return new Response(null,{status});}});
  const connection=await session.configure({provider:provider.id,endpoint:provider.endpoint,key:'fixture-only'});
  await assert.rejects(session.send({provider:provider.id,handle:connection.handle,model:'test-model',messages:[{role:'user',content:'Hello'}]}),error=>{
   // Electron adds an IPC context prefix. UI extracts only the fixed failure text.
   const wrapped=new Error("Error invoking remote method 'omh:personal:send': Error: "+error.message);
   assert.match(personalFailure(wrapped),expected[status]);return true;
  });
  assert.equal(calls,1);session.expire();
 }
});
test('catalog errors and unknown transport errors use bounded, nonsecret labels',()=>{
 const msg='The provider is busy or rate-limited. Retry discovery later. Your selection has not changed.';
 assert.match(personalFailure(new Error(msg),true),/Retry discovery later.*Your selection is unchanged/);
 const raw='fixture internal error details';
 assert.ok(!personalFailure(new Error(raw)).includes(raw));
 assert.ok(!personalFailure(new Error(raw),true).includes(raw));
});
