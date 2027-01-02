#!/bin/bash
# Qualification only: unchanged XCTest runner settings, one loopback TLS fixture, no AUT.
set -euo pipefail
umask 077
test "${OMH_TLS_QUALIFICATION_ONLY:-}" = 1
test "${GITHUB_ACTIONS:-}" = true
test "${GITHUB_EVENT_NAME:-}" = workflow_dispatch
test "${GITHUB_RUN_ATTEMPT:-}" = 1
test "${OMH_RUNNER_KIND:-}" = github-hosted
test "${OMH_REPOSITORY_PRIVATE:-}" = false
test "${GITHUB_REPOSITORY:-}" = tjcrims0nx/openmind-harness
test "${GITHUB_SHA:-}" = "$(git rev-parse HEAD)"
test "$(uname -s)" = Darwin
test "$(uname -m)" = arm64
test "$(stat -f %Su /dev/console)" = "$(id -un)"
test "${ImageVersion:-}" = 20261215.0602.1 || { echo 'TLS_QUALIFICATION_ONLY: runner image differs'; exit 1; }
test "$(sw_vers -buildVersion)" = 24H241 || { echo 'TLS_QUALIFICATION_ONLY: OS build differs'; exit 1; }
test "$(xcodebuild -version 2>/dev/null)" = $'Xcode 16.4\nBuild version 16F6' || { echo 'TLS_QUALIFICATION_ONLY: Xcode build differs'; exit 1; }
src="$PWD/scripts/mac-ui"
echo "a2bcc027ae1761bdb4f723a3ec60a3edfc44799d42c7ad93eff4611bdd45b32b  $src/project.rb" | shasum -a 256 -c - >/dev/null 2>&1 || { echo 'TLS_QUALIFICATION_ONLY: project generator differs'; exit 1; }
base="$(cd "$RUNNER_TEMP" 2>/dev/null && pwd -P)" || { echo 'TLS_QUALIFICATION_ONLY: scratch unavailable'; exit 1; }
root="$(mktemp -d "$RUNNER_TEMP/omh-native.XXXXXXXX" 2>/dev/null)" || { echo 'TLS_QUALIFICATION_ONLY: scratch initialization failed'; exit 1; }
fixturePID=
cleanup() {
  local ret=$?
  if test -n "$fixturePID"; then
    kill -TERM "$fixturePID" 2>/dev/null || true
    wait "$fixturePID" 2>/dev/null || true
  fi
  case "$root" in "$base"/omh-native.*)
    if test -d "$root" && test ! -L "$root"; then rm -rf -- "$root" >/dev/null 2>&1 || true; fi ;;
  esac
  exit "$ret"
}
trap cleanup EXIT
case "$root" in "$base"/omh-native.*) ;; *) echo 'TLS_QUALIFICATION_ONLY: unqualified scratch'; exit 1;; esac
cd "$root" 2>/dev/null || { echo 'TLS_QUALIFICATION_ONLY: scratch unavailable'; exit 1; }

# Disposable private CA + exact IP-SAN server leaf. Never import either into a store.
cat > ca.ext <<'EXT'
[req]
distinguished_name=dn
prompt=no
x509_extensions=ca
[dn]
CN=OMH fixture test CA
[ca]
basicConstraints=critical,CA:true,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
EXT
cat > leaf.ext <<'EXT'
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=IP:127.0.0.1
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EXT
openssl="$(brew --prefix openssl@3 2>/dev/null)/bin/openssl"
test -x "$openssl" || { echo 'TLS_QUALIFICATION_ONLY: OpenSSL unavailable'; exit 1; }
{
  "$openssl" req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -config ca.ext -keyout ca.key -out ca.pem
  "$openssl" req -new -newkey rsa:2048 -nodes -sha256 -subj /CN=127.0.0.1 -keyout leaf.key -out leaf.csr
  "$openssl" x509 -req -sha256 -days 1 -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -extfile leaf.ext -out leaf.pem
  "$openssl" verify -CAfile ca.pem -purpose sslserver -verify_ip 127.0.0.1 leaf.pem
  "$openssl" x509 -in ca.pem -outform DER -out ca.der
  "$openssl" x509 -in leaf.pem -outform DER -out leaf.der
} > cert.log 2>&1 || { echo 'TLS_QUALIFICATION_ONLY: fixture certificate generation or validation failed'; exit 1; }

cat > fixture.cjs <<'NODE'
'use strict';
const https = require('node:https');
const fs = require('node:fs');
const assert = require('node:assert/strict');
function validateRequest(req, port) {
  assert.equal(req.method,'POST');
  assert.equal(req.url,'/nonce');
  assert.equal(req.httpVersion,'1.1');
  assert.equal(req.headers.host,'127.0.0.1:'+port);
  assert.equal(req.headers['content-type'],'application/octet-stream');
  assert.equal(req.headers['content-length'],'32');
  for (const field of ['authorization','proxy-authorization','cookie','transfer-encoding'])
    assert(!Object.hasOwn(req.headers,field));
}
function validateBody(body) {
  assert.equal(body.length,32);
  assert(body.some(byte=>byte!==0));
}
function main() {
  let tcp=0,tls=0,requests=0,completed=0,invalid=false,stopping=false;
  const server=https.createServer({
    key:fs.readFileSync('leaf.key'),
    cert:fs.readFileSync('leaf.pem'),
    minVersion:'TLSv1.3',maxVersion:'TLSv1.3',
    requestCert:false,
    requestTimeout:6000,headersTimeout:5000,keepAliveTimeout:1000,
  },async(req,res)=>{
    try {
      assert(!invalid&&!stopping&&++requests===1);
      validateRequest(req,server.address().port);
      assert.equal(req.socket.remoteAddress,'127.0.0.1');
      assert.equal(req.socket.localAddress,'127.0.0.1');
      assert.equal(req.socket.getProtocol(),'TLSv1.3');
      const parts=[];let length=0;
      for await(const part of req){length+=part.length;assert(length<=32);parts.push(part);}
      const body=Buffer.concat(parts);validateBody(body);
      assert(!invalid&&!stopping);
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':32,
        'Cache-Control':'no-store','Connection':'close'});
      res.once('finish',()=>{completed++;});
      res.end(body);
    }catch{invalid=true;res.destroy();}
  });
  server.on('connection',socket=>{
    if (++tcp!==1||socket.remoteAddress!=='127.0.0.1'||socket.localAddress!=='127.0.0.1'){
      invalid=true;socket.destroy();
    }
  });
  server.on('secureConnection',socket=>{
    if (++tls!==1||socket.getProtocol()!=='TLSv1.3'){invalid=true;socket.destroy();}
  });
  server.on('tlsClientError',()=>{invalid=true;});
  server.on('clientError',(_,socket)=>{invalid=true;socket.destroy();});
  server.on('error',()=>{process.exitCode=1;});
  const deadline=setTimeout(()=>{invalid=true;stop();},180000);
  function stop(){
    if(stopping)return;stopping=true;
    server.close(()=>{
      clearTimeout(deadline);
      if(!invalid&&tcp===1&&tls===1&&requests===1&&completed===1){
        console.log('TLS_FIXTURE_SERVER_VERIFIED');
      }else{
        console.log('TLS_FIXTURE_SERVER_UNQUALIFIED');
        process.exitCode=1;
      }
    });
    server.closeAllConnections();
  }
  process.on('SIGTERM',stop);
  server.listen(0,'127.0.0.1',()=>{
    try {
      fs.writeFileSync('tls-endpoint','https://127.0.0.1:'+server.address().port+'/nonce',{flag:'wx',mode:0o600});
    }catch{invalid=true;stop();}
  });
}
if(require.main===module)main();
module.exports={validateRequest,validateBody};
NODE
node -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)' || { echo 'TLS_QUALIFICATION_ONLY: Node unavailable'; exit 1; }
node fixture.cjs > fixture.log 2>&1 &
fixturePID=$!
for i in {1..100}; do if test -s tls-endpoint; then break; fi; sleep .1; done
test -s tls-endpoint || { echo 'TLS_QUALIFICATION_ONLY: fixture unavailable'; exit 1; }

cat > NativeUI.swift <<'SWIFT'
import XCTest
import Foundation
import CoreFoundation
import CFNetwork
import Security

final class ProbeDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
 let completed = XCTestExpectation(description:"fixture task completed")
 let metricsCollected = XCTestExpectation(description:"fixture metrics collected")
 private let lock = NSLock()
 private let url: URL
 private let anchor: SecCertificate
 private let anchorDER: Data
 private let leafDER: Data
 private let nonce: Data
 private var state: [String: Bool] = [
  "trustValidated":false,"challengeRejected":false,"redirected":false,
  "responseValid":false,"responseBounded":true,"nonceEcho":false,
  "metricsValid":false,"taskCompleted":false,"taskError":true
 ]
 private var body = Data()
 private var challenges = 0
 private var errorClass = "not-completed"

 init(url: URL, anchor: SecCertificate, anchorDER: Data, leafDER: Data, nonce: Data) {
  self.url=url;self.anchor=anchor;self.anchorDER=anchorDER;self.leafDER=leafDER;self.nonce=nonce
 }

 private func authenticate(_ challenge: URLAuthenticationChallenge,
  _ reply: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
  lock.lock()
  challenges += 1
  let space=challenge.protectionSpace
  guard challenges == 1, challenge.previousFailureCount == 0,
        space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
        space.protocol == "https", space.host == "127.0.0.1",
        space.port == url.port, let trust=space.serverTrust,
        SecTrustSetPolicies(trust,SecPolicyCreateSSL(true,"127.0.0.1" as CFString)) == errSecSuccess,
        SecTrustSetAnchorCertificates(trust,[anchor] as CFArray) == errSecSuccess,
        SecTrustSetAnchorCertificatesOnly(trust,true) == errSecSuccess,
        SecTrustSetNetworkFetchAllowed(trust,false) == errSecSuccess,
        SecTrustEvaluateWithError(trust,nil),
        let chain=SecTrustCopyCertificateChain(trust) as? [SecCertificate],
        chain.count == 2,
        SecCertificateCopyData(chain[0]) as Data == leafDER,
        SecCertificateCopyData(chain[1]) as Data == anchorDER else {
   state["challengeRejected"]=true
   lock.unlock()
   reply(.cancelAuthenticationChallenge,nil)
   return
  }
  state["trustValidated"]=true
  lock.unlock()
  reply(.useCredential,URLCredential(trust:trust))
 }
 func urlSession(_ session: URLSession,didReceive challenge: URLAuthenticationChallenge,
  completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
  authenticate(challenge,completionHandler)
 }
 func urlSession(_ session: URLSession,task: URLSessionTask,didReceive challenge: URLAuthenticationChallenge,
  completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
  authenticate(challenge,completionHandler)
 }
 func urlSession(_ session: URLSession,task: URLSessionTask,willPerformHTTPRedirection response: HTTPURLResponse,
  newRequest request: URLRequest,completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
  lock.lock();state["redirected"]=true;lock.unlock()
  completionHandler(nil)
 }
 func urlSession(_ session: URLSession,dataTask: URLSessionDataTask,didReceive response: URLResponse,
  completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
  let http=response as? HTTPURLResponse
  let valid=http?.url == url && http?.statusCode == 200 &&
   http?.mimeType == "application/octet-stream" && response.expectedContentLength == 32
  lock.lock();state["responseValid"]=valid;lock.unlock()
  completionHandler(valid ? .allow : .cancel)
 }
 func urlSession(_ session: URLSession,dataTask: URLSessionDataTask,didReceive data: Data) {
  lock.lock()
  if body.count + data.count > 32 {
   state["responseBounded"]=false;lock.unlock();dataTask.cancel();return
  }
  body.append(data);lock.unlock()
 }
 func urlSession(_ session: URLSession,task: URLSessionTask,didFinishCollecting metrics: URLSessionTaskMetrics) {
  let all=metrics.transactionMetrics
  let valid=metrics.redirectCount == 0 && all.count == 1 && all.first.map{
   $0.request.url == url && $0.request.httpMethod == "POST" &&
   $0.response?.url == url && !$0.isProxyConnection && !$0.isReusedConnection &&
   $0.resourceFetchType == .networkLoad &&
   $0.remoteAddress == "127.0.0.1" && $0.localAddress == "127.0.0.1" &&
   $0.remotePort == url.port && $0.negotiatedTLSProtocolVersion == .TLSv13
  } == true
  lock.lock();state["metricsValid"]=valid;lock.unlock()
  metricsCollected.fulfill()
 }
 func urlSession(_ session: URLSession,task: URLSessionTask,didCompleteWithError error: Error?) {
  lock.lock()
  state["taskCompleted"]=true
  state["taskError"]=error != nil
  state["nonceEcho"]=body == nonce
  if let e=error as NSError? {
   if e.domain != NSURLErrorDomain {errorClass="other-error"}
   else {
    switch e.code {
     case -1022:errorClass="ats-denied"
     case -1001:errorClass="timeout"
     case -1004,-1003,-1009:errorClass="connect-error"
     case -1206 ... -1200:errorClass="tls-error"
     case -999:errorClass="cancelled"
     default:errorClass="other-url-error"
    }
   }
  }else{errorClass="none"}
  lock.unlock()
  completed.fulfill()
 }
 func snapshot() -> ([String:Bool],String) {
  lock.lock();defer {lock.unlock()}
  return (state,errorClass)
 }
}

final class NativeUI: XCTestCase {
 @MainActor func testTLSFixtureQualification() {
  continueAfterFailure=false
  var flags:[String:Bool]=[
   "prepared":false,"proxyConfigDirect":false,"trustValidated":false,"challengeRejected":false,
   "redirected":false,"responseValid":false,"responseBounded":false,"nonceEcho":false,
   "metricsValid":false,"taskCompleted":false,"taskError":true,"waitCompleted":false
  ]
  var reason="preflight"
  defer {
   let output:[String:Any]=["flags":flags,"reason":reason]
   if let bytes=try? JSONSerialization.data(withJSONObject:output,options:[.sortedKeys]) {
    let attachment=XCTAttachment(data:bytes,uniformTypeIdentifier:"public.json")
    attachment.name="OMH_TLS_FIXTURE_QUALIFICATION_ONLY";attachment.lifetime = .keepAlways
    add(attachment)
   }
  }
  guard let root=ProcessInfo.processInfo.environment["OMH_UI_ROOT"],
   URL(fileURLWithPath:root).lastPathComponent.range(of:#"^omh-native\.[A-Za-z0-9]{8}$"#,options:.regularExpression) != nil else{return}
  let fixture=URL(fileURLWithPath:root,isDirectory:true)
  func read(_ name:String)->Data? {
   let path=fixture.appendingPathComponent(name)
   guard let data=try? Data(contentsOf:path),data.count<=4096 else{return nil}
   return data
  }
  guard let endpointBytes=read("tls-endpoint"),
   let endpoint=String(data:endpointBytes,encoding:.utf8),
   let url=URL(string:endpoint),let port=url.port,port>0,port<=65535,
   endpoint == "https://127.0.0.1:\(port)/nonce",
   let caDER=read("ca.der"),let leafDER=read("leaf.der"),
   let anchor=SecCertificateCreateWithData(nil,caDER as CFData),
   SecCertificateCreateWithData(nil,leafDER as CFData) != nil else{return}

  let proxySettings:[String:Int]=[
   kCFNetworkProxiesHTTPEnable as String:0,
   kCFNetworkProxiesHTTPSEnable as String:0,
   kCFNetworkProxiesSOCKSEnable as String:0,
   kCFNetworkProxiesProxyAutoConfigEnable as String:0,
   kCFNetworkProxiesProxyAutoDiscoveryEnable as String:0
  ]
  let direct=CFNetworkCopyProxiesForURL(url as CFURL,proxySettings as CFDictionary).takeRetainedValue() as NSArray
  guard direct.count == 1,let proxy=direct.firstObject as? [String:Any],
   (proxy[kCFProxyTypeKey as String] as? String) == (kCFProxyTypeNone as String) else{reason="proxy-preflight";return}
  flags["proxyConfigDirect"]=true
  var bytes=[UInt8](repeating:0,count:32)
  let status=bytes.withUnsafeMutableBytes{(buf:UnsafeMutableRawBufferPointer) in SecRandomCopyBytes(kSecRandomDefault,buf.count,buf.baseAddress!)}
  guard status == errSecSuccess,bytes.contains(where:{$0 != 0}) else{reason="nonce-generation";return}
  let nonce=Data(bytes)
  let delegate=ProbeDelegate(url:url,anchor:anchor,anchorDER:caDER,leafDER:leafDER,nonce:nonce)
  let config=URLSessionConfiguration.ephemeral
  config.connectionProxyDictionary=proxySettings
  config.tlsMinimumSupportedProtocolVersion = .TLSv13
  config.tlsMaximumSupportedProtocolVersion = .TLSv13
  config.urlCredentialStorage=nil;config.httpCookieStorage=nil;config.urlCache=nil
  config.httpShouldSetCookies=false
  config.requestCachePolicy = .reloadIgnoringLocalCacheData
  config.waitsForConnectivity=false
  config.timeoutIntervalForRequest=5;config.timeoutIntervalForResource=8
  let queue=OperationQueue();queue.maxConcurrentOperationCount=1
  let session=URLSession(configuration:config,delegate:delegate,delegateQueue:queue)
  guard let retained=session.configuration.connectionProxyDictionary as? [String:Int],retained == proxySettings else {
   session.invalidateAndCancel();flags["proxyConfigDirect"]=false;reason="proxy-preflight";return
  }
  flags["prepared"]=true
  var request=URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:5)
  request.httpMethod="POST"
  request.setValue("application/octet-stream",forHTTPHeaderField:"Content-Type")
  request.httpBody=nonce
  let task=session.dataTask(with:request)
  task.resume()
  let waited=XCTWaiter.wait(for:[delegate.completed,delegate.metricsCollected],timeout:15) == .completed
  flags["waitCompleted"]=waited
  session.invalidateAndCancel()
  let (state,errorClass)=delegate.snapshot()
  for (key,value) in state {flags[key]=value}
  if !waited {reason="timeout-metrics-or-task"}
  else if flags["redirected"] == true {reason="redirect"}
  else if flags["challengeRejected"] == true {reason="trust-rejected"}
  else if errorClass != "none" {reason=errorClass}
  else if flags["trustValidated"] != true {reason="trust-not-proven"}
  else if flags["metricsValid"] != true {reason="direct-tls-metrics-not-proven"}
  else if flags["responseValid"] != true || flags["responseBounded"] != true || flags["nonceEcho"] != true {reason="echo-invalid"}
  else {reason="qualified"}
 }
}
SWIFT
ruby "$src/project.rb" > project.log 2>&1 || { echo 'TLS_QUALIFICATION_ONLY: project generation failed'; exit 1; }
xcode_status=0
xcodebuild test -project NativeUI.xcodeproj -scheme NativeUI -destination 'platform=macOS,arch=arm64' -parallel-testing-enabled NO -only-testing:NativeUI/NativeUI/testTLSFixtureQualification -derivedDataPath "$root/build" -resultBundlePath "$root/test.xcresult" > xcode.log 2>&1 || xcode_status=$?
kill -TERM "$fixturePID" 2>/dev/null || true
server_status=0
wait "$fixturePID" || server_status=$?
fixturePID=
xcrun xcresulttool export attachments --path "$root/test.xcresult" --output-path "$root/attachments" > extraction.log 2>&1 || { echo 'TLS_QUALIFICATION_ONLY: diagnostic export failed'; exit 1; }
python3 - "$root" "$xcode_status" "$server_status" <<'PY'
import json,pathlib,sys
root=pathlib.Path(sys.argv[1])
keys={"prepared","proxyConfigDirect","trustValidated","challengeRejected","redirected",
      "responseValid","responseBounded","nonceEcho","metricsValid","taskCompleted","taskError","waitCompleted"}
reasons={"preflight","proxy-preflight","nonce-generation","timeout-metrics-or-task","redirect","trust-rejected",
         "ats-denied","timeout","connect-error","tls-error","cancelled","other-url-error","other-error",
         "not-completed","trust-not-proven","direct-tls-metrics-not-proven","echo-invalid","qualified"}
def pairs(items):
    d={}
    for k,v in items:
        if k in d: raise ValueError("duplicate")
        d[k]=v
    return d
def decode(raw):
    if len(raw)>4096:return None
    try:v=json.loads(raw,object_pairs_hook=pairs)
    except (ValueError,TypeError,RecursionError):return None
    if type(v) is not dict or set(v)!={"flags","reason"} or type(v["reason"]) is not str or v["reason"] not in reasons:return None
    f=v["flags"]
    if type(f) is not dict or set(f)!=keys or not all(type(x) is bool for x in f.values()):return None
    return v
def client_ok(v):
    f=v["flags"]
    return v["reason"]=="qualified" and all(f[k] == (k not in {"challengeRejected","redirected","taskError"}) for k in keys)
records=[]
try:
    for p in (root/"attachments").iterdir():
        if p.is_symlink() or not p.is_file() or p.stat().st_size>4096:continue
        v=decode(p.read_bytes())
        if v is not None:records.append(v)
    log=root/"fixture.log"
    if log.is_symlink() or log.stat().st_size>4096:sys.exit("TLS_QUALIFICATION_ONLY: invalid fixture diagnostic size")
    server=log.read_text(encoding="utf-8").splitlines()
except (OSError,ValueError):sys.exit("TLS_QUALIFICATION_ONLY: diagnostic read failed")
if len(records)!=1:sys.exit("TLS_QUALIFICATION_ONLY: expected one exact diagnostic")
result=records[0]
result["serverVerified"]=sys.argv[3]=="0" and server==["TLS_FIXTURE_SERVER_VERIFIED"]
result["xcodeSucceeded"]=sys.argv[2]=="0"
result["qualified"]=client_ok(result) and result["serverVerified"] and result["xcodeSucceeded"]
print("OMH_TLS_FIXTURE_QUALIFICATION_ONLY="+json.dumps(result,sort_keys=True,separators=(",",":")))
print("TLS_QUALIFICATION_ONLY: no app, provider, receipt, consent or release test executed")
if not result["qualified"]:sys.exit(1)
PY
