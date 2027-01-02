'use strict';
// Test-only signed fixture channel. No application integration or real provider credentials.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const {join,basename} = require('node:path');
const markerNames = ['approve','send','ui-complete','catalog','replied','invalid'];
const stages = [
  ['approve-intent','approve',false], ['approve','approve',true],
  ['send-intent','send',false], ['send','send',true],
  ['ui-complete','ui-complete',true],
];
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const hex = (s,n=64) => typeof s==='string' && s.length===n && /^[0-9a-f]+$/.test(s);
function frame(fields) { return Buffer.from(fields.join('\n')+'\n','utf8'); }
function fields(raw,count) {
  assert(Buffer.isBuffer(raw)&&raw.length<=1024&&raw.length>0);
  assert(raw.every(b=>b===10||(b>=32&&b<=126)));
  const out=raw.toString('ascii').split('\n');
  assert.equal(out.length,count+1); assert.equal(out.pop(),''); return out;
}
function binding(root,providerEndpoint,controlEndpoint,nonce) {
  assert.equal(fs.realpathSync(root),root);
  assert(hex(nonce));
  const bytes=['bundle','hashes','main.ts','control-context','control-ca.der','control-leaf.der'].map(name=>{
    const file=join(root,name),info=fs.lstatSync(file);
    assert(info.isFile()&&!info.isSymbolicLink()&&info.size>0&&info.size<=4096);
    return hash(fs.readFileSync(file));
  });
  const context=fs.readFileSync(join(root,'control-context'),'utf8');
  assert.equal(context,process.env.GITHUB_SHA+'\n'+process.env.OMH_DESKTOP_PACKAGE_SHA256+'\n');
  assert(/^[a-f0-9]{40}\n[a-f0-9]{64}\n$/.test(context));
  return hash(frame(['OMH-UI-BINDING-V1',hash(root),...bytes,hash(providerEndpoint),hash(controlEndpoint),nonce]));
}
function createMarkerStore(root,report=()=>{}) {
  assert.equal(fs.realpathSync(root),root);
  const initial=fs.lstatSync(root,{bigint:true});
  assert(initial.isDirectory()&&!initial.isSymbolicLink()&&(initial.mode&0o777n)===0o700n);
  const memory=new Map();
  let invalid=false;
  const safeReport=category=>{try{report(category);}catch{}};
  function safeRoot(){
    const s=fs.lstatSync(root,{bigint:true});
    assert(s.isDirectory()&&!s.isSymbolicLink()&&s.ino===initial.ino&&s.dev===initial.dev&&
      s.uid===initial.uid&&(s.mode&0o777n)===0o700n);
    assert.equal(fs.realpathSync(root),root);
  }
  function path(name){assert(markerNames.includes(name));return join(root,name);}
  function exists(name){
    safeRoot();
    try{fs.lstatSync(path(name));return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
  }
  function exclusive(name,raw){
    safeRoot();assert(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=1024);
    const fd=fs.openSync(path(name),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
    try{
      fs.writeFileSync(fd,raw);fs.fsyncSync(fd);
      const s=fs.fstatSync(fd,{bigint:true});
      assert(s.isFile()&&s.nlink===1n&&s.uid===initial.uid&&(s.mode&0o777n)===0o600n&&s.size===BigInt(raw.length));
      return {ino:s.ino,dev:s.dev};
    }finally{fs.closeSync(fd);}
  }
  function exact(name,raw,identity) {
    safeRoot();
    const fd=fs.openSync(path(name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
      const s=fs.fstatSync(fd,{bigint:true});
      assert(s.isFile()&&s.nlink===1n&&s.uid===initial.uid&&(s.mode&0o777n)===0o600n&&s.size===BigInt(raw.length));
      assert(s.ino===identity.ino&&s.dev===identity.dev);
      const bytes=Buffer.alloc(raw.length);
      assert.equal(fs.readSync(fd,bytes,0,bytes.length,0),bytes.length);
      assert(bytes.equals(raw));
      const again=fs.lstatSync(path(name),{bigint:true});
      assert(again.ino===s.ino&&again.dev===s.dev&&again.size===s.size&&again.mode===s.mode&&again.nlink===s.nlink);
      return true;
    }finally{fs.closeSync(fd);}
  }
  function poison(){
    if(invalid)return;invalid=true;
    try{exclusive('invalid',Buffer.from('1'));}catch{}
  }
  function has(name){
    if(name==='invalid'){
      try{if(exists(name)){poison();safeReport('marker-invalid-present');}}catch{poison();safeReport('marker-invalid-inspection');}
      return invalid;
    }
    try{
      if(!memory.has(name)){
        if(exists(name)){poison();safeReport('marker-unexpected-file');}
        return false;
      }
      const {raw,identity}=memory.get(name);
      return exact(name,raw,identity);
    }catch{poison();safeReport('marker-integrity-mismatch');return false;}
  }
  function integrity(){
    for(const name of markerNames)has(name);
    return !invalid;
  }
  function write(name,raw){
    assert(!invalid&&integrity()&&!memory.has(name)&&!exists(name));
    const identity=exclusive(name,raw);assert(exact(name,raw,identity));
    memory.set(name,{raw:Buffer.from(raw),identity});
  }
  function markProvider(name){
    if(name==='invalid'){poison();return;}
    assert(['catalog','replied'].includes(name));write(name,Buffer.from('1'));
  }
  function writeReceipt(name,raw){
    assert(['approve','send','ui-complete'].includes(name));write(name,raw);
  }
  return {has,integrity,poison,markProvider,writeReceipt};
}
function createGate({root,bind,nonce,store,reject,report=()=>{}}) {
  assert(hex(bind)&&hex(nonce));
  let key=null,fingerprint=null,prev=null,index=0,invalid=false,finalChecked=false;
  const records=[];
  const safeReport=category=>{try{report(category);}catch{}};
  function poison(category='gate-external-reject'){if(!invalid){invalid=true;store.poison();safeReport(category);reject();}}
  function requireClean(){assert(!invalid&&!finalChecked&&store.integrity());}
  function ack(stage,seq,digest){return frame(['OMH-UI-ACK-V1',bind,nonce,fingerprint,String(seq),stage,digest]);}
  function enroll(raw){
    let category='gate-enroll-order';
    try{
      requireClean();assert(key===null&&index===0);
      category='gate-enroll-markers';
      assert(!markerNames.some(name=>store.has(name)));
      category='gate-enroll-frame-binding';
      const [tag,b,n,publicHex]=fields(raw,4);
      assert(tag==='OMH-UI-ENROLL-V1'&&b===bind&&n===nonce&&hex(publicHex));
      category='gate-enroll-public-key';
      const publicBytes=Buffer.from(publicHex,'hex');
      key=crypto.createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:publicBytes.toString('base64url')},format:'jwk'});
      assert.equal(key.asymmetricKeyType,'ed25519');
      fingerprint=hash(publicBytes);prev=hash(raw);
      return ack('enroll',0,prev);
    }catch{poison(category);throw Error('fixture enrollment denied');}
  }
  function receipt(raw){
    let category='gate-receipt-order';
    try{
      requireClean();assert(key!==null&&index<stages.length);
      const [stage,marker,writes]=stages[index],seq=index+1;
      category='gate-receipt-frame-binding';
      const [tag,b,n,fp,s,phase,pathDigest,previous,signature]=fields(raw,9);
      assert(tag==='OMH-UI-RECEIPT-V1'&&b===bind&&n===nonce&&fp===fingerprint&&s===String(seq)&&phase===stage&&
        pathDigest===hash(join(root,marker))&&previous===prev&&hex(signature,128));
      category='gate-receipt-signature';
      assert(crypto.verify(null,frame([tag,b,n,fp,s,phase,pathDigest,previous]),key,Buffer.from(signature,'hex')));
      category='gate-receipt-marker-integrity';
      const approved=store.has('approve'),catalog=store.has('catalog'),sent=store.has('send'),
        replied=store.has('replied'),complete=store.has('ui-complete');
      assert(!complete&&!invalid&&store.integrity());
      category='gate-receipt-stage-causality';
      if(index<=1)assert(!approved&&!catalog&&!sent&&!replied);
      else if(index<=3)assert(approved&&catalog&&!sent&&!replied);
      else assert(approved&&catalog&&sent&&replied);
      category='gate-receipt-exclusive-write';
      if(writes)store.writeReceipt(marker,raw); // store the exact signed bytes, never a host-authored approval
      category='gate-receipt-postwrite-integrity';
      assert(store.integrity());
      category='gate-receipt-intent-marker';
      if(!writes)assert(!store.has(marker)); // intent cannot authorize a provider request
      prev=hash(raw);records.push(Buffer.from(raw));index++;
      return ack(stage,seq,prev);
    }catch{poison(category);throw Error('fixture receipt denied');}
  }
  function verifyFinal(raw){
    let category='gate-final-order';
    try{
      requireClean();assert(key!==null&&index===stages.length&&records.length===stages.length);
      category='gate-final-frame-binding';
      const [tag,b,n,fp,count,last,signature]=fields(raw,7);
      assert(tag==='OMH-UI-FINAL-V1'&&b===bind&&n===nonce&&fp===fingerprint&&count===String(stages.length)&&last===prev&&hex(signature,128));
      category='gate-final-signature';
      assert(crypto.verify(null,frame([tag,b,n,fp,count,last]),key,Buffer.from(signature,'hex')));
      category='gate-final-marker-integrity';
      assert(markerNames.filter(n=>n!=='invalid').every(n=>store.has(n))&&store.integrity());
      finalChecked=true;
    }catch{poison(category);throw Error('fixture final transcript denied');}
  }
  return {enroll,receipt,verifyFinal,poison,isInvalid:()=>invalid||!store.integrity()};
}
module.exports={hash,frame,binding,createMarkerStore,createGate};
