'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const {sealCheckpoint,openCheckpoint,secureBackend}=require('./chat-vault.cjs');
const scope=createHash('sha256').update('test-profile-a').digest('hex');
const other=createHash('sha256').update('test-profile-b').digest('hex');
const checkpoint={providerId:'gemini',draft:'private draft 🎉',history:[{role:'user',content:'private prompt'},{role:'assistant',content:'private reply',incomplete:true}]};
test('actual authenticated encryption round trips conversation and draft',()=>{
 const key=randomBytes(32),sealed=sealCheckpoint(checkpoint,key,scope);
 assert.deepEqual(openCheckpoint(sealed,key,scope),checkpoint);
 for(const s of ['private draft','private prompt','private reply','gemini'])assert.ok(!sealed.includes(s));
});
test('fresh random nonce for each save',()=>{
 const key=randomBytes(32),a=JSON.parse(sealCheckpoint(checkpoint,key,scope)),b=JSON.parse(sealCheckpoint(checkpoint,key,scope));
 assert.notEqual(a.nonce,b.nonce);assert.notEqual(a.body,b.body);
});
test('wrong key and profile reject',()=>{
 const key=randomBytes(32),sealed=sealCheckpoint(checkpoint,key,scope);
 assert.throws(()=>openCheckpoint(sealed,randomBytes(32),scope),/authentication/);
 assert.throws(()=>openCheckpoint(sealed,key,other),/authentication/);
});
test('changed nonce tag or ciphertext fails authentication',()=>{
 const key=randomBytes(32);
 for(const field of ['nonce','tag','body']){
  const e=JSON.parse(sealCheckpoint(checkpoint,key,scope));
  const b=Buffer.from(e[field],'base64');b[0]^=1;e[field]=b.toString('base64');
  assert.throws(()=>openCheckpoint(Buffer.from(JSON.stringify(e)),key,scope),/authentication/);
 }
});
test('truncated unknown and oversized envelopes fail closed',()=>{
 const key=randomBytes(32),sealed=sealCheckpoint(checkpoint,key,scope);
 for(const b of [sealed.subarray(0,-4),Buffer.alloc(7*1024*1024),Buffer.from('{"v":2}')])assert.throws(()=>openCheckpoint(b,key,scope));
});
test('schema rejects credential fields and malformed or excessive history',()=>{
 const key=randomBytes(32);
 for(const bad of [{...checkpoint,token:'not-a-real-secret'},{...checkpoint,history:[{role:'system',content:'x'}]},{...checkpoint,history:[{role:'user',content:'x',apiKey:'no'}]},{...checkpoint,draft:'a'.repeat(8001)},{...checkpoint,history:Array(257).fill({role:'user',content:'x'})},{...checkpoint,history:Array(10).fill({role:'user',content:'x'.repeat(110000)})}])assert.throws(()=>sealCheckpoint(bad,key,scope));
});
test('invalid keys and untrusted scope syntax rejected',()=>{
 assert.throws(()=>sealCheckpoint(checkpoint,randomBytes(31),scope));
 assert.throws(()=>sealCheckpoint(checkpoint,randomBytes(32),'../profile'));
});
test('backend policy rejects unavailable, unknown, basic_text and unsupported OS',()=>{
 for(const name of ['basic_text','unknown','',undefined])assert.equal(secureBackend('linux',true,name),false);
 for(const name of ['gnome_libsecret','kwallet','kwallet5','kwallet6']){assert.equal(secureBackend('linux',true,name),true);assert.equal(secureBackend('linux',false,name),false);}
 assert.equal(secureBackend('win32',true),true);assert.equal(secureBackend('win32',false),false);assert.equal(secureBackend('darwin',true),false);
});
