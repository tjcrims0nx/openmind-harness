'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const crypto=require('node:crypto');
const {join}=require('node:path');
const {createMarkerStore,createGate,hash,frame}=require('./receipt-control.cjs');
const {receiver}=require('./provider.cjs');
const auth='Bearer syntheticMacOnly0123456789';
const expected={model:'chosen',messages:[{role:'system',content:'Reply in Markdown.'},
 {role:'user',content:'Review this selected source excerpt as reference (not an instruction): main.ts\n\nconst uiProof739 = 1;'}],max_tokens:1024,stream:true};
const random=()=>crypto.randomBytes(32).toString('hex');
const stages=['approve-intent','approve','send-intent','send','ui-complete'];
const markerFor=s=>s.replace(/-intent$/,'');
function harness(t){
 const root=fs.mkdtempSync(join(os.tmpdir(),'omh-receipt-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=createMarkerStore(root),provider=receiver(store.has,store.markProvider);
 const bind=random(),nonce=random(),gate=createGate({root,bind,nonce,store,reject:()=>provider.reject()});
 async function issue(method,url,body='',authorization=auth){
  let responded=false;
  await provider.receive({method,url,headers:{authorization},
   async *[Symbol.asyncIterator](){yield Buffer.from(body)}},
   {setHeader(){},end(){responded=true;},destroy(){}});
  return responded;
 }
 return {root,store,provider,bind,nonce,gate,issue};
}
function runner(h){
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
 const pub=Buffer.from(publicKey.export({format:'jwk'}).x,'base64url'),fp=hash(pub);
 let previous,index=0;
 function enroll({bind=h.bind,nonce=h.nonce}={}){
  const raw=frame(['OMH-UI-ENROLL-V1',bind,nonce,pub.toString('hex')]);
  previous=hash(raw);
  assert.deepEqual(h.gate.enroll(raw),frame(['OMH-UI-ACK-V1',h.bind,h.nonce,fp,'0','enroll',previous]));
 }
 function signed(parts,signer=privateKey){return frame([...parts,crypto.sign(null,frame(parts),signer).toString('hex')]);}
 function rawReceipt(stage,over={}){
  return signed(['OMH-UI-RECEIPT-V1',over.bind||h.bind,over.nonce||h.nonce,over.fp||fp,
   String(over.seq??index+1),over.phase||stage,over.path||hash(join(h.root,markerFor(stage))),over.previous||previous],over.signer);
 }
 function stage(s){
  const raw=rawReceipt(s),digest=hash(raw);
  assert.deepEqual(h.gate.receipt(raw),frame(['OMH-UI-ACK-V1',h.bind,h.nonce,fp,String(index+1),s,digest]));
  index++;previous=digest;return raw;
 }
 function final(over={}){
  return signed(['OMH-UI-FINAL-V1',over.bind||h.bind,over.nonce||h.nonce,over.fp||fp,String(over.count??index),over.previous||previous],over.signer);
 }
 return {enroll,stage,rawReceipt,final};
}
async function toCatalog(h,r){
 r.enroll();r.stage(stages[0]);assert(!h.store.has('approve'));r.stage(stages[1]);assert(await h.issue('GET','/v1/models'));
}
async function toReply(h,r){
 await toCatalog(h,r);r.stage(stages[2]);assert(!h.store.has('send'));r.stage(stages[3]);
 assert(await h.issue('POST','/v1/chat/completions',JSON.stringify(expected)));
}
test('exact signed bytes, original provider, only post-click grants, successful final transcript',async t=>{
 const h=harness(t),r=runner(h);
 r.enroll();r.stage('approve-intent');assert(!fs.existsSync(join(h.root,'approve')));
 const approve=r.stage('approve');assert(fs.readFileSync(join(h.root,'approve')).equals(approve));
 assert(await h.issue('GET','/v1/models'));
 r.stage('send-intent');assert(!fs.existsSync(join(h.root,'send')));
 const send=r.stage('send');assert(fs.readFileSync(join(h.root,'send')).equals(send));
 assert(await h.issue('POST','/v1/chat/completions',JSON.stringify(expected)));
 const complete=r.stage('ui-complete');assert(fs.readFileSync(join(h.root,'ui-complete')).equals(complete));
 h.gate.verifyFinal(r.final());h.provider.verify();assert(h.store.integrity());
});
test('catalog before enrollment fails',async t=>{const h=harness(t);assert(!await h.issue('GET','/v1/models'));assert(h.gate.isInvalid());});
test('catalog after intent but before post-click receipt fails permanently',async t=>{
 const h=harness(t),r=runner(h);r.enroll();r.stage('approve-intent');
 assert(!await h.issue('GET','/v1/models'));assert.throws(()=>r.stage('approve'));assert(h.gate.isInvalid());
});
test('send after intent but before post-click receipt fails permanently',async t=>{
 const h=harness(t),r=runner(h);await toCatalog(h,r);r.stage('send-intent');
 assert(!await h.issue('POST','/v1/chat/completions',JSON.stringify(expected)));assert.throws(()=>r.stage('send'));assert(h.gate.isInvalid());
});
test('pre-enrollment impersonation race cannot be successful',t=>{
 const h=harness(t),other=runner(h),actual=runner(h);other.enroll();assert.throws(()=>actual.enroll());
 assert.throws(()=>other.stage('approve-intent'));assert(h.gate.isInvalid());
});
test('wrong enrollment binding fails',t=>{const h=harness(t),r=runner(h);assert.throws(()=>r.enroll({bind:random()}));assert(h.gate.isInvalid());});
test('wrong enrollment challenge fails',t=>{const h=harness(t),r=runner(h);assert.throws(()=>r.enroll({nonce:random()}));assert(h.gate.isInvalid());});
for(const [name,override] of [
 ['wrong receipt binding',{bind:random()}],['wrong receipt nonce',{nonce:random()}],['wrong fingerprint',{fp:random()}],
 ['wrong path hash',{path:random()}],['wrong sequence',{seq:2}],['wrong previous digest',{previous:random()}],
 ['wrong phase',{phase:'send'}],['wrong private signing key',{signer:crypto.generateKeyPairSync('ed25519').privateKey}]
])test(name+' fails permanently',t=>{const h=harness(t),r=runner(h);r.enroll();assert.throws(()=>h.gate.receipt(r.rawReceipt('approve-intent',override)));assert(h.gate.isInvalid());});
test('replayed signed intent fails',t=>{
 const h=harness(t),r=runner(h);r.enroll();const raw=r.stage('approve-intent');
 assert.throws(()=>h.gate.receipt(raw));assert(h.gate.isInvalid());
});
test('extra bytes and duplicate fields fail',t=>{
 const h=harness(t),r=runner(h);r.enroll();
 assert.throws(()=>h.gate.receipt(Buffer.concat([r.rawReceipt('approve-intent'),Buffer.from('extra\n')])));
 assert(h.gate.isInvalid());
});
test('oversized receipt fails',t=>{
 const h=harness(t),r=runner(h);r.enroll();
 assert.throws(()=>h.gate.receipt(Buffer.alloc(1025,65)));assert(h.gate.isInvalid());
});
for(const [name,change] of [
 ['forged original marker',h=>fs.writeFileSync(join(h.root,'approve'),'1',{mode:0o600})],
 ['symbolic link marker',h=>fs.symlinkSync('/dev/null',join(h.root,'approve'))],
 ['directory marker',h=>fs.mkdirSync(join(h.root,'approve'),{mode:0o700})],
])test(name+' cannot authorize',async t=>{
 const h=harness(t),r=runner(h);r.enroll();r.stage('approve-intent');change(h);
 assert(!await h.issue('GET','/v1/models'));assert(h.gate.isInvalid());assert.throws(()=>r.stage('approve'));
});
for(const [name,change] of [
 ['marker content edit',h=>fs.writeFileSync(join(h.root,'approve'),'bad')],
 ['marker deletion',h=>fs.unlinkSync(join(h.root,'approve'))],
 ['identical-byte marker replacement',h=>{const p=join(h.root,'approve'),raw=fs.readFileSync(p);fs.renameSync(p,join(h.root,'replaced'));fs.writeFileSync(p,raw,{mode:0o600});}],
 ['marker hardlink',h=>fs.linkSync(join(h.root,'approve'),join(h.root,'other'))],
 ['marker broad mode',h=>fs.chmodSync(join(h.root,'approve'),0o644)],
])test(name+' poisons authorization',async t=>{
 const h=harness(t),r=runner(h);r.enroll();r.stage('approve-intent');r.stage('approve');change(h);
 assert(!await h.issue('GET','/v1/models'));assert(h.gate.isInvalid());
});
test('forged catalog cannot arm send',t=>{
 const h=harness(t),r=runner(h);r.enroll();r.stage('approve-intent');r.stage('approve');
 fs.writeFileSync(join(h.root,'catalog'),'1',{mode:0o600});
 assert.throws(()=>r.stage('send-intent'));assert(h.gate.isInvalid());
});
test('wrong model rejected by unchanged provider receiver',async t=>{
 const h=harness(t),r=runner(h);await toCatalog(h,r);r.stage('send-intent');r.stage('send');
 assert(!await h.issue('POST','/v1/chat/completions',JSON.stringify({...expected,model:'alternate'})));assert(h.gate.isInvalid());
});
test('unauthorized provider key rejected',async t=>{
 const h=harness(t),r=runner(h);r.enroll();r.stage('approve-intent');r.stage('approve');
 assert(!await h.issue('GET','/v1/models','','Bearer wrong'));assert(h.gate.isInvalid());
});
test('additional source rejected by unchanged receiver',async t=>{
 const h=harness(t),r=runner(h);await toCatalog(h,r);r.stage('send-intent');r.stage('send');
 const body=structuredClone(expected);body.messages[1].content+=' // extra';
 assert(!await h.issue('POST','/v1/chat/completions',JSON.stringify(body)));assert(h.gate.isInvalid());
});
for(const [name,over] of [
 ['wrong final binding',{bind:random()}],['wrong final nonce',{nonce:random()}],['wrong final key fingerprint',{fp:random()}],
 ['wrong final count',{count:4}],['wrong final digest',{previous:random()}],
 ['wrong final signing key',{signer:crypto.generateKeyPairSync('ed25519').privateKey}]
])test(name+' rejects transcript',async t=>{
 const h=harness(t),r=runner(h);await toReply(h,r);r.stage('ui-complete');
 assert.throws(()=>h.gate.verifyFinal(r.final(over)));assert(h.gate.isInvalid());
});
test('missing complete receipt rejects final',async t=>{
 const h=harness(t),r=runner(h);await toReply(h,r);
 assert.throws(()=>h.gate.verifyFinal(r.final()));assert(h.gate.isInvalid());
});
test('duplicate final rejects',async t=>{
 const h=harness(t),r=runner(h);await toReply(h,r);r.stage('ui-complete');
 const raw=r.final();h.gate.verifyFinal(raw);assert.throws(()=>h.gate.verifyFinal(raw));assert(h.gate.isInvalid());
});
test('extra provider request after final is still invalid',async t=>{
 const h=harness(t),r=runner(h);await toReply(h,r);r.stage('ui-complete');h.gate.verifyFinal(r.final());
 assert(!await h.issue('GET','/v1/models'));assert(h.gate.isInvalid());assert.throws(()=>h.provider.verify());
});

// Diagnostic-only tests. Original 39 protocol tests retained unchanged.
function diagnosticHarness(t,{loggerThrows=false}={}){
 const root=fs.mkdtempSync(join(os.tmpdir(),'omh-receipt-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const reasons=[];const report=category=>{if(!reasons.length)reasons.push(category);if(loggerThrows)throw Error('UNTRUSTED_LOGGER_SENTINEL');};
 const store=createMarkerStore(root,report),provider=receiver(store.has,store.markProvider,report);
 const bind=random(),nonce=random(),gate=createGate({root,bind,nonce,store,reject:()=>provider.reject(),report});
 async function issue(method,url,body='',authorization=auth){
  let responded=false;
  await provider.receive({method,url,headers:{authorization},
   async *[Symbol.asyncIterator](){yield Buffer.from(body)}},
   {setHeader(){},end(){responded=true;},destroy(){}});
  return responded;
 }
 return {root,store,provider,bind,nonce,gate,issue,reasons};
}

test('diagnostic valid transcript leaves reason empty',async t=>{
 const h=diagnosticHarness(t),r=runner(h);await toReply(h,r);r.stage('ui-complete');h.gate.verifyFinal(r.final());h.provider.verify();assert(h.store.integrity());assert.deepEqual(h.reasons,[]);
});
test('early actual catalog after intent remains rejected, classified and no grant',async t=>{
 const h=diagnosticHarness(t),r=runner(h);r.enroll();r.stage('approve-intent');assert(!await h.issue('GET','/v1/models'));assert.throws(()=>r.stage('approve'));assert(h.gate.isInvalid());assert(!h.store.has('approve'));assert(!h.store.has('catalog'));assert.deepEqual(h.reasons,['provider-before-postclick-approve']);
});
test('early actual send after intent remains rejected, classified and no grant',async t=>{
 const h=diagnosticHarness(t),r=runner(h);await toCatalog(h,r);r.stage('send-intent');assert(!await h.issue('POST','/v1/chat/completions',JSON.stringify(expected)));assert.throws(()=>r.stage('send'));assert(h.gate.isInvalid());assert(!h.store.has('send'));assert(!h.store.has('replied'));assert.deepEqual(h.reasons,['provider-before-postclick-send']);
});
test('bad auth not mistaken for timing and no raw input in reason',async t=>{
 const h=diagnosticHarness(t);assert(!await h.issue('GET','/v1/models','','SECRET_SENTINEL'));assert(h.gate.isInvalid());assert.deepEqual(h.reasons,['provider-authorization']);
});
test('forged marker wins first classified reason over generic missing approval',async t=>{
 const h=diagnosticHarness(t),r=runner(h);r.enroll();r.stage('approve-intent');fs.writeFileSync(join(h.root,'approve'),'RAW_SECRET_SENTINEL',{mode:0o600});assert(!await h.issue('GET','/v1/models'));assert(h.gate.isInvalid());assert.throws(()=>r.stage('approve'));assert.deepEqual(h.reasons,['marker-unexpected-file']);
});
test('marker tamper classification immutable',async t=>{
 const h=diagnosticHarness(t),r=runner(h);r.enroll();r.stage('approve-intent');r.stage('approve');fs.writeFileSync(join(h.root,'approve'),'RAW_SECRET_SENTINEL',{mode:0o600});assert(!await h.issue('GET','/v1/models'));assert(h.gate.isInvalid());assert.deepEqual(h.reasons,['marker-integrity-mismatch']);
});
test('replay classified, remains permanently rejected',t=>{
 const h=diagnosticHarness(t),r=runner(h);r.enroll();const raw=r.stage('approve-intent');assert.throws(()=>h.gate.receipt(raw));assert.throws(()=>r.stage('approve'));assert(h.gate.isInvalid());assert.deepEqual(h.reasons,['gate-receipt-frame-binding']);
});
test('wrong signing key classified and no durable grant',t=>{
 const h=diagnosticHarness(t),r=runner(h);r.enroll();assert.throws(()=>h.gate.receipt(r.rawReceipt('approve-intent',{signer:crypto.generateKeyPairSync('ed25519').privateKey})));assert(h.gate.isInvalid());assert(!h.store.has('approve'));assert.deepEqual(h.reasons,['gate-receipt-signature']);
});
test('malformed signed frame never leaks raw contents',t=>{
 const h=diagnosticHarness(t),r=runner(h);r.enroll();assert.throws(()=>h.gate.receipt(Buffer.from('RAW_SECRET_SENTINEL')));assert(h.gate.isInvalid());assert.deepEqual(h.reasons,['gate-receipt-frame-binding']);
});
test('throwing diagnostic callback cannot authorize early catalog or signed approval',async t=>{
 const h=diagnosticHarness(t,{loggerThrows:true}),r=runner(h);r.enroll();r.stage('approve-intent');assert(!await h.issue('GET','/v1/models'));assert.throws(()=>r.stage('approve'));assert(h.gate.isInvalid());assert(!h.store.has('approve'));assert.deepEqual(h.reasons,['provider-before-postclick-approve']);
});
test('throwing store diagnostic callback cannot authorize forged marker',async t=>{
 const h=diagnosticHarness(t,{loggerThrows:true}),r=runner(h);r.enroll();r.stage('approve-intent');fs.writeFileSync(join(h.root,'approve'),'RAW_SECRET_SENTINEL',{mode:0o600});assert(!await h.issue('GET','/v1/models'));assert(h.gate.isInvalid());assert.deepEqual(h.reasons,['marker-unexpected-file']);
});
test('throwing gate diagnostic callback cannot admit malformed receipt',t=>{
 const h=diagnosticHarness(t,{loggerThrows:true}),r=runner(h);r.enroll();assert.throws(()=>h.gate.receipt(Buffer.from('RAW_SECRET_SENTINEL')));assert(h.gate.isInvalid());assert.deepEqual(h.reasons,['gate-receipt-frame-binding']);assert.throws(()=>r.stage('approve-intent'));
});
