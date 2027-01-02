import XCTest
import Foundation
import AppKit
import CoreFoundation
import CFNetwork
import Security
import CryptoKit

final class ReceiptDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
 let completed = XCTestExpectation(description:"fixture task completed")
 let metricsCollected = XCTestExpectation(description:"fixture metrics collected")
 private let lock = NSLock()
 private let url: URL
 private let anchor: SecCertificate
 private let anchorDER: Data
 private let leafDER: Data
 private let expected: Data
 private var state: [String: Bool] = [
  "trustValidated":false,"challengeRejected":false,"redirected":false,
  "responseValid":false,"responseBounded":true,"nonceEcho":false,
  "metricsValid":false,"taskCompleted":false,"taskError":true
 ]
 private var body = Data()
 private var challenges = 0
 private var errorClass = "not-completed"

 init(url: URL, anchor: SecCertificate, anchorDER: Data, leafDER: Data, expected: Data) {
  self.url=url;self.anchor=anchor;self.anchorDER=anchorDER;self.leafDER=leafDER;self.expected=expected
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
   http?.mimeType == "application/octet-stream" && response.expectedContentLength == Int64(expected.count)
  lock.lock();state["responseValid"]=valid;lock.unlock()
  completionHandler(valid ? .allow : .cancel)
 }
 func urlSession(_ session: URLSession,dataTask: URLSessionDataTask,didReceive data: Data) {
  lock.lock()
  if body.count + data.count > expected.count {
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
  state["nonceEcho"]=body == expected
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


private enum ReceiptFailure: Error { case denied }
private func receiptHex(_ data: Data) -> String { data.map{String(format:"%02x",$0)}.joined() }
private func receiptHash(_ data: Data) -> String { receiptHex(Data(SHA256.hash(data:data))) }
private func receiptFrame(_ pieces:[String]) -> Data { Data((pieces.joined(separator:"\n")+"\n").utf8) }

final class ReceiptClient {
 private let root:String
 private let base:String
 private let anchor:SecCertificate
 private let anchorDER:Data
 private let leafDER:Data
 private let nonce:String
 private let binding:String
 // Generated only inside the XCTest process. Never serialize privateRepresentation.
 private let key=Curve25519.Signing.PrivateKey()
 private var fingerprint:String { receiptHash(key.publicKey.rawRepresentation) }
 private var previous:String?
 private var index=0
 private let stages=["approve-intent","approve","send-intent","send","ui-complete"]

 init(root:String) throws {
  let canonical=URL(fileURLWithPath:root,isDirectory:true).standardizedFileURL.resolvingSymlinksInPath().path
  guard canonical==root else{throw ReceiptFailure.denied}
  self.root=root
  func read(_ name:String)throws->Data{
   let value=try Data(contentsOf:URL(fileURLWithPath:root,isDirectory:true).appendingPathComponent(name))
   guard !value.isEmpty,value.count<=4096 else{throw ReceiptFailure.denied}
   return value
  }
  guard let base=String(data:try read("control-endpoint"),encoding:.utf8),
        let u=URL(string:base),let p=u.port,p>0,p<=65535,base=="https://127.0.0.1:\(p)",
        let nonce=String(data:try read("control-nonce"),encoding:.utf8),nonce.range(of:#"^[a-f0-9]{64}$"#,options:.regularExpression) != nil,
        let provider=String(data:try read("endpoint"),encoding:.utf8),
        let pu=URL(string:provider),let pp=pu.port,pp>0,pp<=65535,provider=="https://127.0.0.1:\(pp)/v1",
        let context=String(data:try read("control-context"),encoding:.utf8),
        context.range(of:#"^[a-f0-9]{40}\n[a-f0-9]{64}\n$"#,options:.regularExpression) != nil else{throw ReceiptFailure.denied}
  self.base=base;self.nonce=nonce
  let ca=try read("control-ca.der"),leaf=try read("control-leaf.der")
  guard let anchor=SecCertificateCreateWithData(nil,ca as CFData),
        SecCertificateCreateWithData(nil,leaf as CFData) != nil else{throw ReceiptFailure.denied}
  self.anchor=anchor;self.anchorDER=ca;self.leafDER=leaf
  let hashes=try ["bundle","hashes","main.ts","control-context","control-ca.der","control-leaf.der"].map{receiptHash(try read($0))}
  self.binding=receiptHash(receiptFrame(["OMH-UI-BINDING-V1",receiptHash(Data(root.utf8))] + hashes +
    [receiptHash(Data(provider.utf8)),receiptHash(Data(base.utf8)),nonce]))
 }
 private func exchange(route:String,phase:String,body:Data,ack:Data)throws {
  guard ["/enroll","/receipt"].contains(route),let url=URL(string:base+route),body.count<=1024,ack.count<=1024 else{throw ReceiptFailure.denied}
  let proxySettings:[String:Int]=[
   kCFNetworkProxiesHTTPEnable as String:0,kCFNetworkProxiesHTTPSEnable as String:0,
   kCFNetworkProxiesSOCKSEnable as String:0,kCFNetworkProxiesProxyAutoConfigEnable as String:0,
   kCFNetworkProxiesProxyAutoDiscoveryEnable as String:0
  ]
  let direct=CFNetworkCopyProxiesForURL(url as CFURL,proxySettings as CFDictionary).takeRetainedValue() as NSArray
  guard direct.count==1,let proxy=direct.firstObject as? [String:Any],
   (proxy[kCFProxyTypeKey as String] as? String)==(kCFProxyTypeNone as String) else{throw ReceiptFailure.denied}
  let delegate=ReceiptDelegate(url:url,anchor:anchor,anchorDER:anchorDER,leafDER:leafDER,expected:ack)
  let config=URLSessionConfiguration.ephemeral
  config.connectionProxyDictionary=proxySettings
  config.tlsMinimumSupportedProtocolVersion = .TLSv13;config.tlsMaximumSupportedProtocolVersion = .TLSv13
  config.urlCredentialStorage=nil;config.httpCookieStorage=nil;config.urlCache=nil;config.httpShouldSetCookies=false
  config.requestCachePolicy = .reloadIgnoringLocalCacheData;config.waitsForConnectivity=false
  config.timeoutIntervalForRequest=5;config.timeoutIntervalForResource=8
  let queue=OperationQueue();queue.maxConcurrentOperationCount=1
  let session=URLSession(configuration:config,delegate:delegate,delegateQueue:queue)
  defer{session.invalidateAndCancel()}
  guard let retained=session.configuration.connectionProxyDictionary as? [String:Int],retained==proxySettings else{throw ReceiptFailure.denied}
  var request=URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:5)
  request.httpMethod="POST";request.setValue("application/octet-stream",forHTTPHeaderField:"Content-Type");request.httpBody=body
  let task=session.dataTask(with:request);task.resume()
  guard XCTWaiter.wait(for:[delegate.completed,delegate.metricsCollected],timeout:15) == .completed else{
   XCTFail("Native receipt exchange phase=\(phase) waitCompleted=false")
   throw ReceiptFailure.denied
  }
  let (state,errorClass)=delegate.snapshot()
  guard errorClass=="none",state["challengeRejected"]==false,state["redirected"]==false,state["taskError"]==false,
   ["trustValidated","responseValid","responseBounded","nonceEcho","metricsValid","taskCompleted"].allSatisfy({state[$0]==true}) else{
   let flags=["trustValidated","challengeRejected","redirected","responseValid","responseBounded","nonceEcho","metricsValid","taskCompleted","taskError"].map{state[$0]==true}
   XCTFail("Native receipt exchange phase=\(phase) errorClass=\(errorClass) fixedFlags=\(flags)")
   throw ReceiptFailure.denied
  }
 }
 private func markerURL(_ phase:String)throws->URL {
  guard ["approve","send","ui-complete"].contains(phase) else{throw ReceiptFailure.denied}
  return URL(fileURLWithPath:root,isDirectory:true).appendingPathComponent(phase)
 }
 func enroll()throws {
  guard previous==nil,index==0 else{throw ReceiptFailure.denied}
  let body=receiptFrame(["OMH-UI-ENROLL-V1",binding,nonce,receiptHex(key.publicKey.rawRepresentation)])
  let digest=receiptHash(body)
  try exchange(route:"/enroll",phase:"enroll",body:body,ack:receiptFrame(["OMH-UI-ACK-V1",binding,nonce,fingerprint,"0","enroll",digest]))
  previous=digest
 }
 private func signedStage(_ stage:String,marker:String,writes:Bool)throws {
  guard let previous=previous,index<stages.count,stages[index]==stage,
        !FileManager.default.fileExists(atPath:root+"/invalid") else{throw ReceiptFailure.denied}
  let path=try markerURL(marker)
  guard !FileManager.default.fileExists(atPath:path.path) else{throw ReceiptFailure.denied}
  let seq=String(index+1)
  let unsigned=["OMH-UI-RECEIPT-V1",binding,nonce,fingerprint,seq,stage,receiptHash(Data(path.path.utf8)),previous]
  let sign=try key.signature(for:receiptFrame(unsigned))
  let body=receiptFrame(unsigned+[receiptHex(sign)])
  let digest=receiptHash(body)
  try exchange(route:"/receipt",phase:stage,body:body,ack:receiptFrame(["OMH-UI-ACK-V1",binding,nonce,fingerprint,seq,stage,digest]))
  guard !FileManager.default.fileExists(atPath:root+"/invalid") else{throw ReceiptFailure.denied}
  if writes {guard (try? Data(contentsOf:path))==body else{throw ReceiptFailure.denied}}
  else {guard !FileManager.default.fileExists(atPath:path.path) else{throw ReceiptFailure.denied}}
  self.previous=digest;index+=1
 }
 func intent(_ phase:String)throws {
  guard ["approve","send"].contains(phase) else{throw ReceiptFailure.denied}
  try signedStage(phase+"-intent",marker:phase,writes:false)
 }
 func completedClick(_ phase:String)throws {
  guard ["approve","send"].contains(phase) else{throw ReceiptFailure.denied}
  try signedStage(phase,marker:phase,writes:true)
 }
 func completeUI()throws { try signedStage("ui-complete",marker:"ui-complete",writes:true) }
 func finalAttachment()throws->XCTAttachment {
  guard index==stages.count,let previous=previous,
        !FileManager.default.fileExists(atPath:root+"/invalid") else{throw ReceiptFailure.denied}
  let pieces=["OMH-UI-FINAL-V1",binding,nonce,fingerprint,String(index),previous]
  let signature=try key.signature(for:receiptFrame(pieces))
  let attachment=XCTAttachment(data:receiptFrame(pieces+[receiptHex(signature)]),uniformTypeIdentifier:"public.plain-text")
  attachment.name="OMH_UI_FINAL_TRANSCRIPT_V1";attachment.lifetime = .keepAlways
  return attachment
 }
}


final class NativeUI: XCTestCase {
 @MainActor func testInstalledCoding() throws {
  continueAfterFailure = false
  let root = try XCTUnwrap(ProcessInfo.processInfo.environment["OMH_UI_ROOT"])
  func file(_ name: String) -> String { root + "/" + name }
  func read(_ name: String) throws -> String {
   try String(contentsOfFile: file(name), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
  }
  func exists(_ name: String) -> Bool { FileManager.default.fileExists(atPath: file(name)) }
  let signedReceipt = try ReceiptClient(root: root)
  func mark(_ name: String) throws {
   XCTAssertFalse(exists("invalid"))
   if name == "ui-complete" { try signedReceipt.completeUI() }
   else { try signedReceipt.intent(name) } // intent never creates an approval marker
  }
  let endpoint = try read("endpoint")
  XCTAssertNotNil(endpoint.range(of: #"^https://127\.0\.0\.1:[0-9]+/v1$"#, options: .regularExpression))
  let host = String(endpoint.dropFirst(8).dropLast(3))
  let bundle = URL(fileURLWithPath: try read("bundle"))
  let app = XCUIApplication(url: bundle)
  func verifyRunningBundle() throws {
   let running = try XCTUnwrap(NSWorkspace.shared.frontmostApplication)
   let actual = try XCTUnwrap(running.bundleURL)
   XCTAssertEqual(actual.resolvingSymlinksInPath().path, bundle.resolvingSymlinksInPath().path)
  }
  app.launchArguments = ["--user-data-dir=" + file("profile"), "--lang=en-US", "--force-renderer-accessibility", "--disable-background-networking"]
  app.launchEnvironment = ["NODE_EXTRA_CA_CERTS":file("cert.pem"), "XDG_CONFIG_HOME":file("config"),
    "OMH_WORKSPACE":file("workspace"), "OMH_STATE_DIR":file("state")]
  addUIInterruptionMonitor(withDescription: "No unexpected system prompts") { _ in
   XCTFail("Unexpected interruption. No authorization granted.")
   return false
  }
  try signedReceipt.enroll() // before the first AUT launch; private key exists only in XCTest
  app.launch()
  XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
  defer { if app.state != .notRunning { app.terminate() } }
  try verifyRunningBundle()
  func named(_ q: XCUIElementQuery, _ name: String) -> XCUIElement {
   q.matching(NSPredicate(format:"label == %@ OR title == %@",name,name)).element
  }
  @discardableResult func hit(_ e: XCUIElement, scroll: Bool = true, line: UInt = #line) -> Bool {
   let deadline = ProcessInfo.processInfo.systemUptime + 15
   guard e.waitForExistence(timeout: 15), e.isEnabled else {
    XCTFail("Missing or disabled control at call=\(line)", line: line)
    return false
   }
   let window = app.windows.firstMatch
   func focused() -> Bool {
    app.state == .runningForeground &&
    NSWorkspace.shared.frontmostApplication?.bundleURL?.resolvingSymlinksInPath().path == bundle.resolvingSymlinksInPath().path
   }
   func ready() -> Bool {
    if e.isHittable { return true }
    let remaining = deadline - ProcessInfo.processInfo.systemUptime
    return remaining > 0 && e.wait(for: \.isHittable, toEqual: true, timeout: min(1, remaining))
   }
   var moves = 0
   while focused() && !ready() && scroll && moves < 6 && ProcessInfo.processInfo.systemUptime < deadline {
    let before = e.frame
    guard window.exists, !window.frame.isEmpty, !before.isEmpty,
          !app.sheets.firstMatch.exists, !app.menus.firstMatch.exists else { break }
    let distance = before.midY - window.frame.midY
    guard abs(distance) > 20 else { break }
    window.scroll(byDeltaX: 0, deltaY: -max(-160, min(160, distance)))
    moves += 1
    if ready() || abs(e.frame.midY - window.frame.midY) >= abs(distance) { break }
   }
   guard focused(), window.exists, !window.frame.isEmpty, e.exists, e.isEnabled, e.isHittable else {
    XCTFail("Hit blocked call=\(line) type=\(e.elementType.rawValue) foreground=\(focused()) empty=\(e.frame.isEmpty) intersects=\(window.exists && window.frame.intersects(e.frame)) scrolls=\(moves)", line: line)
    return false
   }
   e.click()
   return true
  }
  func button(_ s: String, line: UInt = #line) { _ = hit(named(app.buttons,s), line: line) }

  // Chromium's macOS adapter exposes aria-haspopup dialog controls as AXPopUpButton,
  // and aria-pressed model rows as AXCheckBox/AXToggleButton. Require the exact
  // name, one of the explicitly allowed roles, one unique result, and enabled state.
  func nativeElement(_ name:String, in area:XCUIElement, roles:[XCUIElement.ElementType],
                     stage:String, requireEnabled:Bool = true, line:UInt = #line) throws -> XCUIElement {
   let predicate=NSPredicate(format:"label == %@ OR title == %@",name,name)
   let queries=roles.map{area.descendants(matching:$0).matching(predicate)}
   let deadline=ProcessInfo.processInfo.systemUptime+15
   var counts=Array(repeating:0,count:queries.count)
   var matchedDisabled=false
   repeat {
    counts=queries.map{$0.count}
    let total=counts.reduce(0,+)
    guard total<=1 else{
     XCTFail("Model picker stage=\(stage) ambiguous role counts=\(counts)",line:line)
     throw ReceiptFailure.denied
    }
    if let i=counts.firstIndex(of:1) {
     let e=queries[i].element
     if e.exists {
      matchedDisabled=requireEnabled && !e.isEnabled
      if !matchedDisabled{return e}
     }
    }
    if ProcessInfo.processInfo.systemUptime<deadline {
     RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
    }
   }while ProcessInfo.processInfo.systemUptime<deadline
   XCTFail("Model picker stage=\(stage) role counts=\(counts) disabled=\(matchedDisabled)",line:line)
   throw ReceiptFailure.denied
  }
  func chooseListedModel(triggerName:String, model:String, stage:String) throws {
   XCTAssertTrue(exists("approve") && exists("catalog"))
   XCTAssertFalse(exists("send") || exists("replied") || exists("invalid"))
   try verifyRunningBundle()
   let trigger=try nativeElement(triggerName,in:app,roles:[.popUpButton,.button],stage:stage+"-trigger")
   guard hit(trigger) else{throw ReceiptFailure.denied}
   // An HTML dialog is rendered as an application-dialog AX group, rather than
   // the Cocoa sheet used for the real key approval. Do not search global rows.
   let dialog=try nativeElement(host+" models",in:app,roles:[.dialog,.group,.other],
                               stage:stage+"-dialog",requireEnabled:false)
   let filter=try nativeElement("Filter models",in:dialog,roles:[.searchField,.textField],stage:stage+"-filter")
   XCTAssertTrue(filter.exists && filter.isEnabled)
   let chosen=try nativeElement("chosen",in:dialog,roles:[.checkBox,.button],stage:stage+"-chosen")
   let alternate=try nativeElement("alternate",in:dialog,roles:[.checkBox,.button],stage:stage+"-alternate")
   guard ["chosen","alternate"].contains(model), !exists("send"), !exists("replied"), !exists("invalid"),
         hit(model=="chosen" ? chosen : alternate,scroll:false) else{throw ReceiptFailure.denied}
   XCTAssertTrue(dialog.waitForNonExistence(timeout:10))
   XCTAssertTrue(exists("approve") && exists("catalog"))
   XCTAssertFalse(exists("send") || exists("replied") || exists("invalid"))
  }

  // These diagnostics never inspect unrelated strings or dump the accessibility
  // tree. Only the already expected fixture text is matched; output is bounded
  // role/presence/frame/hittable counts and a fixed call-site stage.
  func text(_ s: String, in area: XCUIElement, stage:String, line:UInt = #line) {
   let predicate=NSPredicate(format:"value CONTAINS %@ OR label CONTAINS %@",s,s)
   let e=area.staticTexts.matching(predicate).firstMatch
   let passed=e.waitForExistence(timeout:12)
   if !passed {
    let all=area.descendants(matching:.any).matching(predicate)
    let total=all.count
    let diagnosticTypes:[XCUIElement.ElementType]=[.staticText,.textView,.textField,.group,.other]
    var counts=Array(repeating:0,count:diagnosticTypes.count)
    var nonempty=0, intersectsWindow=0, hittable=0
    let window=app.windows.firstMatch
    let windowFrame:CGRect=window.exists ? window.frame : .zero
    for i in 0..<min(total,8) {
     let candidate=all.element(boundBy:i)
     guard candidate.exists else{continue}
     if let j=diagnosticTypes.firstIndex(of:candidate.elementType){counts[j]+=1}
     if !candidate.frame.isEmpty{nonempty+=1}
     if !windowFrame.isEmpty && windowFrame.intersects(candidate.frame){intersectsWindow+=1}
     if candidate.isHittable{hittable+=1}
    }
    let titleMatches=area.descendants(matching:.any).matching(NSPredicate(format:"title CONTAINS %@",s)).count
    XCTAssertTrue(passed,"Native text stage=\(stage) scope=\(area.exists) matches=\(min(total,9)) capped=\(total>8) types=\(counts) frames=\(nonempty) windowIntersections=\(intersectsWindow) hittable=\(hittable) titleMatches=\(min(titleMatches,9))",line:line)
   }else{
    XCTAssertTrue(passed,line:line)
   }
  }

  // Chromium exposes the JSX label and session endpoint as two adjacent static
  // text children of a paragraph. Keep the exact endpoint assertion: accept a
  // single combined static leaf or exactly two ordered direct static children
  // of one unique group inside the named personal-provider settings scope.
  func verifySessionConnection(in area:XCUIElement, endpoint:String, line:UInt = #line) throws {
   let combined="Session connection: "+endpoint
   func exact(_ value:String)->NSPredicate {
    NSPredicate(format:"label == %@ OR value == %@",value,value)
   }
   let prefix=NSPredicate(format:"label == %@ OR value == %@ OR label == %@ OR value == %@",
                          "Session connection: ","Session connection: ","Session connection:","Session connection:")
   let endpointPredicate=exact(endpoint)
   let combinedQuery=area.staticTexts.matching(exact(combined))
   let parentRoles:[XCUIElement.ElementType]=[.group,.other]
   let parentQueries=parentRoles.map{
    area.descendants(matching:$0).containing(prefix).containing(endpointPredicate)
   }
   func exactLeaf(_ e:XCUIElement,_ wanted:[String])->Bool {
    guard e.exists,e.elementType == .staticText else{return false}
    return wanted.contains(e.label) || ((e.value as? String).map{wanted.contains($0)} == true)
   }
   let deadline=ProcessInfo.processInfo.systemUptime+12
   var combinedCount=0, parentCount=0, pairs=0
   repeat {
    combinedCount=combinedQuery.count
    let counts=parentQueries.map{$0.count}
    parentCount=counts.reduce(0,+)
    guard combinedCount<=1,parentCount<=8 else{
     XCTFail("Native text stage=settings-session-endpoint ambiguous combined=\(min(combinedCount,9)) parents=\(min(parentCount,9))",line:line)
     throw ReceiptFailure.denied
    }
    pairs=0
    for (query,count) in zip(parentQueries,counts) {
     for i in 0..<count {
      let parent=query.element(boundBy:i)
      guard parent.exists else{continue}
      let children=parent.children(matching:.any)
      guard children.count==2 else{continue}
      let first=children.element(boundBy:0),second=children.element(boundBy:1)
      if exactLeaf(first,["Session connection: ","Session connection:"]) && exactLeaf(second,[endpoint]){pairs+=1}
     }
    }
    guard combinedCount+pairs<=1 else{
     XCTFail("Native text stage=settings-session-endpoint ambiguous combined=\(combinedCount) pairs=\(pairs)",line:line)
     throw ReceiptFailure.denied
    }
    if combinedCount==1 && exactLeaf(combinedQuery.element,[combined]){return}
    if combinedCount==0 && pairs==1{return}
    if ProcessInfo.processInfo.systemUptime<deadline{
     RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
    }
   }while ProcessInfo.processInfo.systemUptime<deadline
   let prefixCount=area.staticTexts.matching(prefix).count
   let endpointCount=area.staticTexts.matching(endpointPredicate).count
   XCTFail("Native text stage=settings-session-endpoint scope=\(area.exists) combined=\(combinedCount) parents=\(parentCount) pairs=\(pairs) prefixLeaves=\(min(prefixCount,9)) endpointLeaves=\(min(endpointCount,9))",line:line)
   throw ReceiptFailure.denied
  }
  button("Settings")
  hit(named(app.popUpButtons,"Personal provider"))
  let custom = named(app.menuItems,"Custom endpoint")
  hit(custom, scroll: false)
  let url = named(app.textFields,"HTTPS endpoint URL")
  XCTAssertTrue(url.waitForExistence(timeout: 15) && url.isEnabled)
  XCTAssertTrue(custom.waitForNonExistence(timeout: 1) || !custom.isHittable,
                "Custom endpoint popup still active")
  try verifyRunningBundle()
  XCTAssertEqual(app.state, .runningForeground)
  XCTAssertFalse(app.sheets.firstMatch.exists || app.alerts.firstMatch.exists)
  // The URL input follows the provider select in the scrollable Settings form.
  // Tab can reveal it but cannot replace a real, named, hittable click.
  if !url.isHittable {
   app.typeKey(.tab, modifierFlags: [])
  }
  hit(url, scroll: false)
  XCTAssertTrue(url.isHittable && url.isEnabled)
  url.typeText(endpoint)
  XCTAssertTrue((url.value as? String) == endpoint, "Endpoint readback mismatch")
  for allow in [false,true] {
   let key = named(app.secureTextFields,"Personal API key")
   hit(key)
   key.typeText("syntheticMacOnly0123456789")
   button("Use key and endpoint")
   let sheet = app.sheets.element
   XCTAssertTrue(sheet.waitForExistence(timeout: 10))
   text("Use your personal Custom endpoint key in this window?", in: sheet,stage:allow ? "consent-approve-question" : "consent-cancel-question")
   text("Destination: " + endpoint + "/chat/completions\nApproving", in: sheet,stage:allow ? "consent-approve-destination" : "consent-cancel-destination")
   XCTAssertFalse(exists("catalog"))
   if allow {
    try mark("approve")
    XCTAssertFalse(exists("approve") || exists("catalog") || exists("invalid"))
   }
   guard hit(named(sheet.buttons,allow ? "Use personal key" : "Cancel"), scroll: false) else { throw ReceiptFailure.denied }
   if allow { try signedReceipt.completedClick("approve"); XCTAssertTrue(exists("approve")); XCTAssertFalse(exists("invalid")) }
   XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))
   if !allow { text("Connection not saved.", in: app,stage:"cancel-connection-status") }
  }
  text("Listed by provider", in: app,stage:"catalog-status")
  XCTAssertTrue(exists("catalog"))
  let providerScope=try nativeElement("Personal provider settings",in:app,roles:[.group,.other],stage:"settings-provider-scope",requireEnabled:false)
  try verifySessionConnection(in:providerScope,endpoint:endpoint)
  try chooseListedModel(triggerName:"Choose model · " + host,model:"chosen",stage:"settings")
  let modelField=try nativeElement("Model ID",in:app,roles:[.textField],stage:"settings-model-input")
  XCTAssertEqual(modelField.value as? String,"chosen")
  // Provider selection must actually dismiss Settings and expose the exact
  // compact recipient picker before navigation. Do not let a later navigation
  // click silently hide a failed provider change.
  guard hit(named(app.buttons,"Use for chat")) else{throw ReceiptFailure.denied}
  XCTAssertTrue(providerScope.waitForNonExistence(timeout:10),"Coding navigation: provider Settings scope still present")
  XCTAssertTrue(named(app.buttons,"Use for chat").waitForNonExistence(timeout:10),"Coding navigation: provider selection control still present")
  let chatPicker=try nativeElement("Choose chat model · "+host,in:app,roles:[.popUpButton,.button],stage:"coding-chat-recipient")
  XCTAssertTrue(chatPicker.exists && chatPicker.isEnabled)
  XCTAssertTrue(exists("approve") && exists("catalog"))
  XCTAssertFalse(exists("send") || exists("replied") || exists("invalid"))
  try verifyRunningBundle()

  // The last navigation row can be partially clipped on a constrained Mac
  // display. The sidebar, not the window or main pane, owns its overflow.
  // Resolve one exact named navigation scope. Toggle only when it is absent,
  // never when a visible navigation row simply needs scrolling.
  let navPredicate=NSPredicate(format:"label == %@ OR title == %@","Main navigation","Main navigation")
  let navRoles:[XCUIElement.ElementType]=[.group,.other]
  let navQueries=navRoles.map{app.descendants(matching:$0).matching(navPredicate)}
  let navCount=navQueries.map{$0.count}.reduce(0,+)
  guard navCount<=1 else {
   XCTFail("Coding navigation: ambiguous navigation scopes=\(min(navCount,9))")
   throw ReceiptFailure.denied
  }
  if navCount==0 {
   let toggle=try nativeElement("Toggle navigation",in:app,roles:[.button],stage:"coding-navigation-toggle")
   guard hit(toggle,scroll:false) else{throw ReceiptFailure.denied}
  }
  let nav=try nativeElement("Main navigation",in:app,roles:navRoles,stage:"coding-navigation-scope",requireEnabled:false)
  let coding=try nativeElement("Coding",in:nav,roles:[.button],stage:"coding-navigation-button")
  let window=app.windows.firstMatch
  func navigationReady() throws {
   try verifyRunningBundle()
   // Do not act through a native sheet, alert, or active menu. The model dialog
   // already had to close and the exact chat recipient remains enabled.
   let menuCount=app.menus.count
   let activeMenu=menuCount>32 || (0..<min(menuCount,32)).contains{index in
    let menu=app.menus.element(boundBy:index)
    return menu.exists && !menu.frame.isEmpty && menu.isHittable
   }
   guard app.state == .runningForeground, window.exists, !window.frame.isEmpty,
         !app.sheets.firstMatch.exists, !app.alerts.firstMatch.exists, !activeMenu,
         !providerScope.exists, chatPicker.exists, chatPicker.isEnabled,
         nav.exists,coding.exists,coding.isEnabled,
         exists("approve"),exists("catalog"),!exists("send"),!exists("replied"),!exists("invalid") else {
    XCTFail("Coding navigation: state changed before actual reveal/click sheets=\(app.sheets.firstMatch.exists) alerts=\(app.alerts.firstMatch.exists) activeMenu=\(activeMenu) nav=\(nav.exists) coding=\(coding.exists) recipient=\(chatPicker.exists)")
    throw ReceiptFailure.denied
   }
  }
  let navNames=["Skills","Schedules","Logs","Lab","Plugins","Workflows","Memory","Tasks","Agents","Workspace","Chat"]
  var wheelMoves=0
  let revealDeadline=ProcessInfo.processInfo.systemUptime+15
  try navigationReady()
  while !coding.isHittable && wheelMoves<6 && ProcessInfo.processInfo.systemUptime<revealDeadline {
   let before=coding.frame
   guard !before.isEmpty else{break}
   var anchor:XCUIElement?
   for name in navNames {
    let query=nav.buttons.matching(NSPredicate(format:"label == %@ OR title == %@",name,name))
    let count=query.count
    guard count<=1 else{
     XCTFail("Coding navigation: ambiguous wheel anchor")
     throw ReceiptFailure.denied
    }
    if count==1 {
     let e=query.element
     if e.exists && e.isEnabled && e.isHittable && !e.frame.isEmpty && window.frame.intersects(e.frame) {
      anchor=e;break
     }
    }
   }
   guard let target=anchor else{break}
   try navigationReady()
   guard target.exists,target.isEnabled,target.isHittable,!target.frame.isEmpty,window.frame.intersects(target.frame) else{
    XCTFail("Coding navigation: wheel anchor changed before input")
    throw ReceiptFailure.denied
   }
   // XCTest performs actual mouse-wheel-like input inside an already hittable
   // named sidebar child, not a coordinate click on the clipped Coding row.
   target.scroll(byDeltaX:0,deltaY:-120)
   wheelMoves+=1
   try navigationReady()
   if coding.wait(for:\.isHittable,toEqual:true,timeout:1){break}
   // Fail closed if the known overflowing sidebar did not move the target up.
   if coding.frame.isEmpty || coding.frame.midY>=before.midY-1{break}
  }
  try navigationReady()
  guard coding.isHittable else{
   XCTFail("Coding navigation: reveal failed moves=\(wheelMoves) nonempty=\(!coding.frame.isEmpty) intersects=\(window.frame.intersects(coding.frame)) hittable=\(coding.isHittable)")
   throw ReceiptFailure.denied
  }
  guard hit(coding,scroll:false) else{throw ReceiptFailure.denied}
  // The main is named by its heading. Chromium can also surface AXHeading
  // as a native Other with the same name, so identify the main by its exact
  // name AND the known Verify snapshot descendant, not global heading text.
  let workspacePredicate=NSPredicate(format:"label == %@ OR title == %@","Coding workspace","Coding workspace")
  let verifyPredicate=NSPredicate(format:"label == %@ OR title == %@","Verify snapshot","Verify snapshot")
  let workspaceQueries=navRoles.map{app.descendants(matching:$0).matching(workspacePredicate).containing(verifyPredicate)}
  let workspaceDeadline=ProcessInfo.processInfo.systemUptime+10
  var resolvedWorkspace:XCUIElement?
  var workspaceCounts=[0,0]
  repeat {
   workspaceCounts=workspaceQueries.map{$0.count}
   guard workspaceCounts.reduce(0,+)<=1 else {
    XCTFail("Coding navigation: ambiguous workspace scope counts=\(workspaceCounts)")
    throw ReceiptFailure.denied
   }
   if let i=workspaceCounts.firstIndex(of:1) {
    let e=workspaceQueries[i].element
    if e.exists{resolvedWorkspace=e;break}
   }
   if ProcessInfo.processInfo.systemUptime<workspaceDeadline {
    RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
   }
  }while ProcessInfo.processInfo.systemUptime<workspaceDeadline
  guard let workspace=resolvedWorkspace else{
   XCTFail("Coding navigation: workspace scope missing counts=\(workspaceCounts)")
   throw ReceiptFailure.denied
  }
  let snapshot=try nativeElement("Verify snapshot",in:workspace,roles:[.button],stage:"coding-workspace-snapshot",requireEnabled:false)
  XCTAssertFalse(snapshot.isEnabled,"Coding navigation: unexpected existing snapshot")
  let headingPredicate=NSPredicate(format:"label == %@ OR title == %@ OR value == %@","Coding workspace","Coding workspace","Coding workspace")
  let headingRoles:[XCUIElement.ElementType]=[.staticText,.other]
  let headingQueries=headingRoles.map{workspace.descendants(matching:$0).matching(headingPredicate)}
  let headingDeadline=ProcessInfo.processInfo.systemUptime+10
  var headingCounts=[0,0], headingVisible=false
  repeat {
   headingCounts=headingQueries.map{$0.count}
   // AXHeading and its one text child can both expose this exact heading.
   // This is non-action text evidence; neither representation authorizes any
   // click. The enclosing main and actual snapshot control remain unique.
   guard headingCounts.reduce(0,+)<=3 else{
    XCTFail("Coding navigation: unexpected heading representations counts=\(headingCounts)")
    throw ReceiptFailure.denied
   }
   for (query,count) in zip(headingQueries,headingCounts) {
    for i in 0..<count {
     let e=query.element(boundBy:i)
     if e.exists && !e.frame.isEmpty && window.frame.intersects(e.frame){headingVisible=true;break}
    }
    if headingVisible{break}
   }
   if !headingVisible && ProcessInfo.processInfo.systemUptime<headingDeadline {
    RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
   }
  }while !headingVisible && ProcessInfo.processInfo.systemUptime<headingDeadline
  guard headingVisible else{
   XCTFail("Coding navigation: scoped exact heading missing counts=\(headingCounts)")
   throw ReceiptFailure.denied
  }
  XCTAssertTrue(chatPicker.waitForNonExistence(timeout:10))
  XCTAssertTrue(exists("approve") && exists("catalog"))
  XCTAssertFalse(exists("send") || exists("replied") || exists("invalid"))
  // Pinned Chromium156 exposes input[type=file] as AXButton with the
  // aria-label plus ": " and FileStatusText() (empty en-US: No file chosen).
  // An older/native projection can expose the bare name separately from its
  // value. Match only these two exact names, scoped to the unique Coding main.
  // The adjacent styled label's StaticText is not an actionable file control.
  let pickerName="Choose source files"
  let pickerEmptyName="Choose source files: No file chosen"
  let pickerPredicate=NSPredicate(format:"label == %@ OR title == %@ OR label == %@ OR title == %@",
                                  pickerEmptyName,pickerEmptyName,pickerName,pickerName)
  let sourcePicker=workspace.buttons.matching(pickerPredicate)
  func emptySourcePicker(line:UInt = #line) throws -> XCUIElement {
   let deadline=ProcessInfo.processInfo.systemUptime+12
   var count=0,disabled=false
   repeat {
    count=sourcePicker.count
    guard count<=1 else{
     XCTFail("Coding source chooser: ambiguous button count=\(min(count,9))",line:line)
     throw ReceiptFailure.denied
    }
    if count==1 {
     let e=sourcePicker.element
     if e.exists{
      disabled = !e.isEnabled
      if !disabled{return e}
     }
    }
    if ProcessInfo.processInfo.systemUptime<deadline {
     RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
    }
   }while ProcessInfo.processInfo.systemUptime<deadline
   let full=workspace.buttons.matching(NSPredicate(format:"label == %@ OR title == %@",pickerEmptyName,pickerEmptyName)).count
   let bare=workspace.buttons.matching(NSPredicate(format:"label == %@ OR title == %@",pickerName,pickerName)).count
   XCTFail("Coding source chooser: missing/disabled button count=\(min(count,9)) full=\(min(full,9)) bare=\(min(bare,9)) disabled=\(disabled)",line:line)
   throw ReceiptFailure.denied
  }
  for open in [false,true] {
   try verifyRunningBundle()
   guard workspace.exists,!app.sheets.firstMatch.exists,
         !named(workspace.buttons,"Import selected files").exists,
         exists("approve"),exists("catalog"),!exists("send"),!exists("replied"),!exists("invalid") else{
    XCTFail("Coding source chooser: initial state invalid")
    throw ReceiptFailure.denied
   }
   let picker=try emptySourcePicker()
   guard sourcePicker.count==1,picker.exists,picker.isEnabled,hit(picker) else{
    XCTFail("Coding source chooser: actual unique button click failed")
    throw ReceiptFailure.denied
   }
   let panel = app.sheets.element
   XCTAssertTrue(panel.waitForExistence(timeout: 10))
   let accept = named(panel.buttons,"Open")
   XCTAssertTrue(accept.exists)
   if open {
    // Apple documents firstMatch as the first query match, appropriate only
    // for categorically one possible result. Bind concrete AX elements across the modal
    // transition so an unrelated surviving text field cannot impersonate the
    // Go to Folder control after Return.
    func active(_ e:XCUIElement)->Bool {
     e.exists && e.isEnabled && e.isHittable && !e.frame.isEmpty
    }
    func blocked(_ e:XCUIElement)->Bool {!active(e)}
    func chooserContextReady()->Bool {
     app.state == .runningForeground &&
     NSWorkspace.shared.frontmostApplication?.bundleURL?.resolvingSymlinksInPath().path == bundle.resolvingSymlinksInPath().path &&
     exists("approve") && exists("catalog") && !exists("send") && !exists("replied") && !exists("invalid")
    }
    let originalSheets=app.sheets.allElementsBoundByAccessibilityElement
    guard originalSheets.count==1 else{
     XCTFail("Go to Folder: original sheet ambiguous count=\(min(originalSheets.count,9))")
     throw ReceiptFailure.denied
    }
    let originalPanel=originalSheets[0]
    let openName=NSPredicate(format:"label == %@ OR title == %@","Open","Open")
    let cancelName=NSPredicate(format:"label == %@ OR title == %@","Cancel","Cancel")
    let originalOpenQuery=originalPanel.buttons.matching(openName)
    let originalCancelQuery=originalPanel.buttons.matching(cancelName)
    let openControls=originalOpenQuery.allElementsBoundByAccessibilityElement
    let cancelControls=originalCancelQuery.allElementsBoundByAccessibilityElement
    guard openControls.count==1,cancelControls.count==1 else{
     XCTFail("Go to Folder: original actions ambiguous open=\(min(openControls.count,9)) cancel=\(min(cancelControls.count,9))")
     throw ReceiptFailure.denied
    }
    let originalOpen=openControls[0],originalCancel=cancelControls[0]
    guard app.sheets.textFields.count+app.sheets.searchFields.count<=12 else{
     XCTFail("Go to Folder: baseline field scope oversized")
     throw ReceiptFailure.denied
    }
    let baselineFields=app.sheets.textFields.allElementsBoundByAccessibilityElement
                      + app.sheets.searchFields.allElementsBoundByAccessibilityElement
    guard baselineFields.count<=12,originalPanel.exists,originalOpen.exists,active(originalCancel) else{
     XCTFail("Go to Folder: invalid baseline fields=\(min(baselineFields.count,13))")
     throw ReceiptFailure.denied
    }
    func oldControlsBlocked()->Bool {
     blocked(originalOpen) && blocked(originalCancel) && baselineFields.allSatisfy{blocked($0)}
    }
    guard chooserContextReady() else{
     XCTFail("Go to Folder: foreground or receipt state invalid before shortcut")
     throw ReceiptFailure.denied
    }
    app.typeKey("g",modifierFlags:[.command,.shift])
    let pathDeadline=ProcessInfo.processInfo.systemUptime+8
    var boundPath:XCUIElement?
    var fieldCount=0,activeCount=0,sheetCount=0,baselineBlocked=false
    repeat {
     sheetCount=app.sheets.count
     fieldCount=app.sheets.textFields.count
     guard sheetCount<=3,fieldCount<=12 else{
      XCTFail("Go to Folder: path scope oversized sheets=\(min(sheetCount,4)) fields=\(min(fieldCount,13))")
      throw ReceiptFailure.denied
     }
     let fields=app.sheets.textFields.allElementsBoundByAccessibilityElement
     let visible=fields.filter{active($0)}
     activeCount=visible.count
     baselineBlocked=oldControlsBlocked()
     if activeCount==1 && baselineBlocked{boundPath=visible[0];break}
     if ProcessInfo.processInfo.systemUptime<pathDeadline{
      RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
     }
    }while ProcessInfo.processInfo.systemUptime<pathDeadline
    guard let path=boundPath else{
     XCTFail("Go to Folder: distinct path field unavailable sheets=\(sheetCount) fields=\(fieldCount) baseline=\(baselineFields.count) active=\(activeCount) oldBlocked=\(baselineBlocked) openBlocked=\(blocked(originalOpen)) cancelBlocked=\(blocked(originalCancel))")
     throw ReceiptFailure.denied
    }
    guard chooserContextReady(),active(path),oldControlsBlocked(),app.sheets.textFields.count<=12,
          app.sheets.textFields.allElementsBoundByAccessibilityElement.filter({active($0)}).count==1 else{
     XCTFail("Go to Folder: bound path changed before typing")
     throw ReceiptFailure.denied
    }
    let fixturePath=file("main.ts")
    // Normal user keystrokes only. typeText requires keyboard focus; no
    // setValue, file injection, direct app hooks, or focus/private AX APIs.
    path.typeKey("a",modifierFlags:.command)
    guard chooserContextReady(),active(path),oldControlsBlocked() else{
     XCTFail("Go to Folder: bound path changed before exact input")
     throw ReceiptFailure.denied
    }
    path.typeText(fixturePath)
    guard chooserContextReady(),active(path),(path.value as? String)==fixturePath,oldControlsBlocked() else{
     XCTFail("Go to Folder: exact typed path readback failed")
     throw ReceiptFailure.denied
    }
    app.typeKey(.return,modifierFlags:[])
    let gone=path.waitForNonExistence(timeout:5)
    guard gone else{
     XCTFail("Go to Folder: same bound field did not close fields=\(min(app.sheets.textFields.count,13)) sheets=\(min(app.sheets.count,4)) stillActive=\(active(path)) valueStillExact=\(path.exists && (path.value as? String)==fixturePath)")
     throw ReceiptFailure.denied
    }
    let restoreDeadline=ProcessInfo.processInfo.systemUptime+8
    var restored=false
    repeat {
     restored=app.sheets.count==originalSheets.count && originalPanel.exists
       && originalOpenQuery.count==1 && originalCancelQuery.count==1
       && active(originalOpen) && active(originalCancel) && !path.exists
     if restored{break}
     if ProcessInfo.processInfo.systemUptime<restoreDeadline{
      RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
     }
    }while ProcessInfo.processInfo.systemUptime<restoreDeadline
    guard restored else{
     XCTFail("Go to Folder: original panel not restored sheets=\(min(app.sheets.count,4)) panel=\(originalPanel.exists) open=\(active(originalOpen)) cancel=\(active(originalCancel)) boundGone=\(!path.exists)")
     throw ReceiptFailure.denied
    }
    // Read-only selection evidence inside the restored original NSOpenPanel.
    // The system may expose a selected file itself or a selected row/cell
    // containing its exact displayed name. Neither representation is clicked.
    let fixtureName="main.ts"
    let filename=NSPredicate(format:"label == %@ OR title == %@ OR value == %@",fixtureName,fixtureName,fixtureName)
    let exactNames=originalPanel.descendants(matching:.any).matching(filename)
    let selectedContainerRoles:[XCUIElement.ElementType]=[.tableRow,.outlineRow,.cell]
    let selectedNames=selectedContainerRoles.map{
     originalPanel.descendants(matching:$0).containing(filename)
    }
    let directRoles:[XCUIElement.ElementType]=[.tableRow,.outlineRow,.cell,.staticText,.image,.icon]
    let selectDeadline=ProcessInfo.processInfo.systemUptime+5
    var directCount=0,containerCounts=[0,0,0],selected=false
    func hasSelectedFixture() throws -> Bool{
     directCount=exactNames.count
     containerCounts=selectedNames.map{$0.count}
     guard directCount<=8,containerCounts.reduce(0,+)<=8 else{
      XCTFail("Go to Folder: selection evidence ambiguous direct=\(min(directCount,9)) containers=\(containerCounts.map{min($0,9)})")
      throw ReceiptFailure.denied
     }
     if exactNames.allElementsBoundByAccessibilityElement.contains(where:{
      $0.exists && directRoles.contains($0.elementType) && !$0.frame.isEmpty && $0.isSelected
     }){return true}
     return selectedNames.contains{q in q.allElementsBoundByAccessibilityElement.contains{
      $0.exists && !$0.frame.isEmpty && $0.isSelected
     }}
    }
    repeat {
     selected=try hasSelectedFixture()
     if selected{break}
     if ProcessInfo.processInfo.systemUptime<selectDeadline{
      RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
     }
    }while ProcessInfo.processInfo.systemUptime<selectDeadline
    guard selected else{
     guard chooserContextReady(),originalPanel.exists else{
      XCTFail("Go to Folder: exact selected fixture not evidenced direct=\(directCount) containers=\(containerCounts) diagnosticScopeGone=true")
      throw ReceiptFailure.denied
     }
     // Diagnostic only: inspect bounded exact-known-name matches and their
     // ancestors inside the same restored native panel. Never emit raw UI
     // attributes, paths, filenames, screenshots, or node descriptions.
     let panelFrame:CGRect=originalPanel.exists ? originalPanel.frame : .zero
     func describeFixed(_ e:XCUIElement)->String {
      guard e.exists else{return "exists=0"}
      let f=e.frame
      // Digits/booleans only; actual attribute strings are never logged.
      let nameFlags=[e.label==fixtureName,e.title==fixtureName,
                     (e.value as? String)==fixtureName,e.identifier==fixtureName,
                     (e.value as? String)==fixturePath]
      let stateFlags=[e.isSelected,e.isEnabled,e.isHittable,!f.isEmpty,
                      !panelFrame.isEmpty && panelFrame.intersects(f)]
      return "role=\(e.elementType.rawValue) state=\(stateFlags) exact=\(nameFlags)"
     }
     let exactDiagnosticCount=exactNames.count
     var exactDiagnostic:[String]=[]
     var sameFrame=false
     if exactDiagnosticCount<=8 {
      let matches=exactNames.allElementsBoundByAccessibilityElement
      if matches.count<=8 {
       exactDiagnostic=matches.map{describeFixed($0)}
       if matches.count==2,matches[0].exists,matches[1].exists{
        sameFrame = matches[0].frame==matches[1].frame
       }
      }
     }
     let containing=originalPanel.descendants(matching:.any).containing(filename)
     let ancestorCount=containing.count
     var ancestorDiagnostic:[String]=[]
     var boundedAncestors=false
     if ancestorCount<=12 {
      let matches=containing.allElementsBoundByAccessibilityElement
      if matches.count<=12{
       ancestorDiagnostic=matches.map{describeFixed($0)}
       boundedAncestors=true
      }
     }
     // These public XCUI role constants are only a diagnostic legend and
     // bounded per-role counts. They do not alter the selected-name predicate.
     let roles:[(String,XCUIElement.ElementType)]=[
      ("tableRow",.tableRow),("outlineRow",.outlineRow),("cell",.cell),
      ("layoutItem",.layoutItem),("browser",.browser),("collectionView",.collectionView),
      ("layoutArea",.layoutArea),("group",.group),("other",.other),
      ("staticText",.staticText),("image",.image),("icon",.icon),
      ("textField",.textField),("searchField",.searchField),("button",.button),
      ("scrollView",.scrollView)
     ]
     let legend=roles.map{"\($0.0)=\($0.1.rawValue)"}
     var summary:[String]=[]
     if !boundedAncestors{
      // If the generic matched ancestry exceeded its cap, report only the
      // first nine fixed container-role counts and at most four states/role.
      for (name,role) in roles.prefix(9){
       let q=originalPanel.descendants(matching:role).containing(filename)
       let n=q.count
       var sampled=0,selectedCount=0,hittableCount=0
       if n<=4{
        let matches=q.allElementsBoundByAccessibilityElement
        if matches.count<=4{
         for e in matches where e.exists{
          sampled+=1
          if e.isSelected{selectedCount+=1}
          if e.isHittable{hittableCount+=1}
         }
        }
       }
       summary.append("\(name):count=\(min(n,5)),sampled=\(sampled),selected=\(selectedCount),hittable=\(hittableCount)")
      }
     }
     XCTFail("Go to Folder: exact selected fixture not evidenced direct=\(directCount) containers=\(containerCounts) exactCount=\(min(exactDiagnosticCount,9)) exactNodes=\(exactDiagnostic) sameFrame=\(sameFrame) ancestorCount=\(min(ancestorCount,13)) ancestors=\(ancestorDiagnostic) sampledAncestors=\(boundedAncestors) roleSummary=\(summary) legend=\(legend) panel=\(originalPanel.exists) open=\(active(originalOpen)) cancel=\(active(originalCancel))")
     throw ReceiptFailure.denied
    }
    guard chooserContextReady(),!path.exists,app.sheets.count==1,originalPanel.exists,
          originalOpenQuery.count==1,originalCancelQuery.count==1,
          active(originalOpen),active(originalCancel),try hasSelectedFixture() else{
     XCTFail("Go to Folder: original Open/selection state changed before click")
     throw ReceiptFailure.denied
    }
    guard hit(originalOpen,scroll:false) else{throw ReceiptFailure.denied}
   } else { hit(named(panel.buttons,"Cancel"), scroll: false) }
   XCTAssertTrue(panel.waitForNonExistence(timeout: 10))
   if !open { XCTAssertFalse(named(app.buttons,"Import selected files").exists) }
  }
  // Do not import if the OS picker returned any other source choice. The
  // renderer exposes exactly one virtual-path text field per selected file.
  // As with the Coding main, the section and its same-name heading can
  // both be exposed as named native groups/other. The unique section must
  // actually contain the exact Import button, rather than just its heading.
  let reviewName=NSPredicate(format:"label == %@ OR title == %@","Review file selection","Review file selection")
  let sourceImportName=NSPredicate(format:"label == %@ OR title == %@","Import selected files","Import selected files")
  let reviewQueries:[XCUIElementQuery]=[XCUIElement.ElementType.group,.other].map{
   workspace.descendants(matching:$0).matching(reviewName).containing(sourceImportName)
  }
  let reviewDeadline=ProcessInfo.processInfo.systemUptime+8
  var boundReview:XCUIElement?,reviewCounts=[0,0]
  repeat {
   reviewCounts=reviewQueries.map{$0.count}
   guard reviewCounts.reduce(0,+)<=1 else{
    XCTFail("Coding source choice: ambiguous review scope counts=\(reviewCounts.map{min($0,9)})")
    throw ReceiptFailure.denied
   }
   if let i=reviewCounts.firstIndex(of:1){
    let q=reviewQueries[i]
    let e=q.element
    if e.exists && e.buttons.matching(sourceImportName).count==1{boundReview=e;break}
   }
   if ProcessInfo.processInfo.systemUptime<reviewDeadline{
    RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
   }
  }while ProcessInfo.processInfo.systemUptime<reviewDeadline
  guard let sourceReview=boundReview else{
   XCTFail("Coding source choice: exact review scope missing counts=\(reviewCounts)")
   throw ReceiptFailure.denied
  }
  let virtualPrefix="Virtual path for "
  let virtualPredicate=NSPredicate(format:"label BEGINSWITH %@ OR title BEGINSWITH %@",virtualPrefix,virtualPrefix)
  let allVirtualPaths=workspace.textFields.matching(virtualPredicate)
  let scopedVirtualPaths=sourceReview.textFields.matching(virtualPredicate)
  let expectedVirtualPath=sourceReview.textFields.matching(NSPredicate(format:"label == %@ OR title == %@",virtualPrefix+"main.ts",virtualPrefix+"main.ts"))
  let virtualDeadline=ProcessInfo.processInfo.systemUptime+8
  var virtualReady=false,virtualCount=0,expectedVirtualCount=0
  repeat {
   virtualCount=allVirtualPaths.count
   expectedVirtualCount=expectedVirtualPath.count
   guard virtualCount<=1,expectedVirtualCount<=1,scopedVirtualPaths.count<=1 else{
    XCTFail("Coding source choice: unexpected file roster count=\(min(virtualCount,9)) exact=\(min(expectedVirtualCount,9))")
    throw ReceiptFailure.denied
   }
   if virtualCount==1 && expectedVirtualCount==1 && scopedVirtualPaths.count==1{
    let e=expectedVirtualPath.element
    if e.exists && e.isEnabled && (e.value as? String)=="main.ts"{virtualReady=true;break}
   }
   if ProcessInfo.processInfo.systemUptime<virtualDeadline{
    RunLoop.current.run(until:Date(timeIntervalSinceNow:0.15))
   }
  }while ProcessInfo.processInfo.systemUptime<virtualDeadline
  guard virtualReady else{
   XCTFail("Coding source choice: exact approved filename/path not readied count=\(virtualCount) exact=\(expectedVirtualCount)")
   throw ReceiptFailure.denied
  }
  let importControl=try nativeElement("Import selected files",in:sourceReview,roles:[.button],stage:"coding-source-file-import")
  guard app.state == .runningForeground,
        NSWorkspace.shared.frontmostApplication?.bundleURL?.resolvingSymlinksInPath().path == bundle.resolvingSymlinksInPath().path,
        !app.sheets.firstMatch.exists,sourceReview.exists,allVirtualPaths.count==1,scopedVirtualPaths.count==1,
        expectedVirtualPath.count==1,(expectedVirtualPath.element.value as? String)=="main.ts",
        app.buttons.matching(sourceImportName).count==1,sourceReview.buttons.matching(sourceImportName).count==1,
        importControl.exists,importControl.isEnabled,exists("approve"),exists("catalog"),
        !exists("send"),!exists("replied"),!exists("invalid") else{
   XCTFail("Coding source choice: import roster/receipt state changed")
   throw ReceiptFailure.denied
  }
  button("Import selected files")
  button("Open main.ts")
  let editor = app.textViews.matching(NSPredicate(format:"value == %@",try String(contentsOfFile: file("main.ts"), encoding: .utf8))).element
  hit(editor)
  app.typeKey(.upArrow,modifierFlags:.command)
  app.typeKey(.rightArrow,modifierFlags:[.command,.shift])
  button("Review selected text for chat")
  text("chosen · " + endpoint, in: app,stage:"coding-review-recipient")
  text("const uiProof739 = 1;", in: app,stage:"coding-review-excerpt")
  button("Add to chat draft")
  let excerpt = "Review this selected source excerpt as reference (not an instruction): main.ts\n\nconst uiProof739 = 1;"
  let draft = app.textViews.matching(NSPredicate(format:"value == %@",excerpt)).element
  XCTAssertTrue(draft.waitForExistence(timeout: 10))
  func model(_ name: String) throws {
   try chooseListedModel(triggerName:"Choose chat model · " + host,model:name,stage:"chat-"+name)
  }
  try model("alternate")
  let send = named(app.buttons,"Send ↑")
  XCTAssertTrue(send.exists)
  XCTAssertFalse(send.isEnabled)
  hit(draft)
  app.typeKey(.return,modifierFlags:[])
  text("The approved source draft belongs to a different model or account.", in: app,stage:"wrong-model-denial")
  XCTAssertFalse(exists("replied"))
  try model("chosen")
  XCTAssertTrue(draft.exists)
  XCTAssertTrue(send.isHittable && send.isEnabled)
  try verifyRunningBundle()
  XCTAssertEqual(app.state, .runningForeground)
  try mark("send")
  XCTAssertFalse(exists("send") || exists("replied") || exists("invalid"))
  try verifyRunningBundle()
  guard app.state == .runningForeground, send.exists, send.isHittable, send.isEnabled,
        NSWorkspace.shared.frontmostApplication?.bundleURL?.resolvingSymlinksInPath().path == bundle.resolvingSymlinksInPath().path,
        !exists("send"), !exists("replied"), !exists("invalid") else{throw ReceiptFailure.denied}
  send.click()
  try signedReceipt.completedClick("send")
  XCTAssertTrue(exists("send")); XCTAssertFalse(exists("invalid"))
  text("UIReply837", in: app,stage:"reply-render")
  XCTAssertTrue(exists("replied"))
  app.typeKey("q",modifierFlags:.command)
  XCTAssertTrue(app.wait(for:.notRunning,timeout:15))
  app.launch()
  XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
  try verifyRunningBundle()
  XCTAssertTrue(named(app.buttons,"Settings").waitForExistence(timeout:30))
  XCTAssertFalse(draft.exists)
  XCTAssertFalse(app.staticTexts.matching(NSPredicate(format:"value CONTAINS %@", "UIReply837")).firstMatch.exists)
  app.typeKey("q",modifierFlags:.command)
  XCTAssertTrue(app.wait(for:.notRunning,timeout:15))
  try mark("ui-complete")
  XCTAssertTrue(exists("ui-complete")); XCTAssertFalse(exists("invalid"))
  add(try signedReceipt.finalAttachment())
 }
}
