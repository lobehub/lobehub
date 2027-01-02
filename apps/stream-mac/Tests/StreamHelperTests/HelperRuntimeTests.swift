import Foundation
import StreamProtocol
import Testing
@testable import StreamHelper

private struct Harness {
  let path = socketPath()
  let gateway = FakeGatewayConnector()
  let sessions = FakeSessions()
  let exits = ExitRecorder()
  let runtime: HelperRuntime

  init(grace: TimeInterval = 120) throws {
    let exits = exits
    runtime = HelperRuntime(socketPath: path, helperVersion: "2.4.0", gateway: gateway, sessions: sessions,
                            graceAfterAppLeaves: grace, peers: .anyone, exit: { exits.record($0) })
    try runtime.start()
  }

  func attach(protocol version: Int = HelperProtocol.version) async throws -> AppClient {
    let app = try #require(AppClient(path: path))
    app.send(#"{"type":"hello","appVersion":"2.4.0","protocol":\#(version)}"#)
    try await eventually { !app.received("welcome").isEmpty }
    return app
  }
}

private let config = #"{"type":"gateway","config":{"deviceId":"studio","gatewayUrl":"https://gw","serverUrl":"https://app","token":"t1","userId":"u1"}}"#

@Test func welcomesTheAppWithItsVersionAndPid() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  let welcome = try #require(app.received("welcome").first)
  #expect(welcome["helperVersion"] as? String == "2.4.0")
  #expect(welcome["protocol"] as? Int == HelperProtocol.version)
  #expect(welcome["pid"] as? Int32 == getpid())
}

@Test func hangsUpOnAnAppSpeakingAnotherProtocolAndRetires() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  h.sessions.setLive([PublishingSession(id: "s1", source: nil, startedAt: 1, viewerName: "Air")])
  let app = try await h.attach(protocol: 99)
  try await eventually { app.isClosed }
  // The app runs other code and will start a matching helper once this one is gone.
  try await Task.sleep(for: .milliseconds(100))
  #expect(h.exits.exited.isEmpty)
  h.sessions.end(sessionId: "s1")
  try await eventually { h.exits.exited == [0] }
}

@Test func aCredentialIssuedWhileTheAppWasAwayReachesItWhenItComesBack() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  h.runtime.saveViewerCredential(deviceId: "air", credential: "issued-away")
  let app = try await h.attach()
  app.send(#"{"type":"viewer-credentials","credentials":{"air":"older","mini":"kept"}}"#)
  try await eventually { app.received("viewer-credential").first?["credential"] as? String == "issued-away" }
  #expect(h.runtime.viewerCredential(for: "air") == "issued-away")
  #expect(h.runtime.viewerCredential(for: "mini") == "kept")
  h.runtime.saveViewerCredential(deviceId: "mini", credential: "new")
  try await eventually { app.received("viewer-credential").contains { $0["credential"] as? String == "new" } }
}

@Test func aRetiringHelperWaitsForTheMacsItShowsToo() async throws {
  final class Viewing: @unchecked Sendable { var on = true }
  let viewing = Viewing()
  let h = try Harness()
  defer { h.runtime.shutdown() }
  h.runtime.isViewing = { viewing.on }
  let app = try await h.attach()
  app.send(#"{"type":"retire"}"#)
  try await Task.sleep(for: .milliseconds(200))
  // A viewer app still shows another Mac: the update must not close it.
  #expect(h.exits.exited.isEmpty)
  viewing.on = false
  h.runtime.viewingChanged()
  try await eventually { h.exits.exited == [0] }
}

@Test func tellsTheAppWhichPermissionToGuideTo() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  h.runtime.reportPermissionNeeded("accessibility")
  try await eventually { app.received("permission-needed").first?["permission"] as? String == "accessibility" }
}

@Test func admitsOnlyAPeerSignedAsRequired() async throws {
  let path = socketPath()
  let runtime = HelperRuntime(socketPath: path, helperVersion: "2.4.0", gateway: FakeGatewayConnector(), sessions: FakeSessions(),
                              peers: .team("ZZZZZZZZZZ"), exit: { _ in })
  try runtime.start()
  defer { runtime.shutdown() }
  let app = try #require(AppClient(path: path))
  app.send(#"{"type":"hello","appVersion":"2.4.0","protocol":\#(HelperProtocol.version)}"#)
  try await eventually { app.isClosed }
  #expect(app.received("welcome").isEmpty)
}

@Test func followsTheSignIn() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  app.send(config)
  try await eventually { h.gateway.calls == ["connect:studio:t1"] }
  app.send(config.replacingOccurrences(of: "\"t1\"", with: "\"t2\""))
  try await eventually { h.gateway.calls.last == "token:t2" }
  app.send(config.replacingOccurrences(of: "studio", with: "other"))
  try await eventually { h.gateway.calls.suffix(2) == ["disconnect", "connect:other:t1"] }
  app.send(#"{"type":"gateway"}"#)
  try await eventually { h.gateway.calls.last == "disconnect" }
}

@Test func reportsGatewayReadinessAlsoToALaterApp() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let first = try await h.attach()
  h.gateway.onReady?(true)
  try await eventually { first.received("gateway-status").last?["ready"] as? Bool == true }
  first.close()
  let second = try await h.attach()
  try await eventually { second.received("gateway-status").last?["ready"] as? Bool == true }
}

@Test func asksTheAppForConsentAndPassesTheAnswerBack() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  async let answer = h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "MacBook Air", credential: nil)
  try await eventually { !app.received("consent-request").isEmpty }
  let request = try #require(app.received("consent-request").first)
  #expect(request["viewerName"] as? String == "MacBook Air")
  app.send(#"{"type":"consent-result","requestId":\#(request["requestId"] as! Int),"granted":true,"credential":"c-new"}"#)
  let result = await answer
  #expect(result == .init(granted: true, credential: "c-new"))
}

@Test func withoutTheAppOnlyKnownUnattendedViewersGetIn() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  // sha256("secret") in hex
  app.send(#"{"type":"viewers","viewers":{"air":{"grantedAt":1,"hash":"2bb80d537b1da3e38bd30361aa855686bde0eacd7162fef6a25fe97bf527a25b","name":"Air","publicKey":"K"}}}"#)
  try await Task.sleep(for: .milliseconds(50))
  app.close()
  try await eventually { !h.runtime.hasApp }
  let signed = ConsentIdentity(peerKey: "K", status: "verified")
  #expect(await h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "Air", credential: "secret", identity: signed) == .init(granted: true, credential: nil))
  #expect(await h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "Air", credential: "wrong", identity: signed) == .init(granted: false, credential: nil))
  #expect(await h.runtime.requestConsent(viewerDeviceId: "ipad", viewerName: "iPad", credential: "secret", identity: signed) == .init(granted: false, credential: nil))
  // The credential alone, or from another key: someone copied it.
  #expect(await h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "Air", credential: "secret") == .init(granted: false, credential: nil))
  #expect(await h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "Air", credential: "secret",
                                         identity: ConsentIdentity(peerKey: "other", status: "changed")) == .init(granted: false, credential: nil))
}

@Test func signsThroughAnAppThatSaysItDoesAndNotOtherwise() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try #require(AppClient(path: h.path))
  app.send(#"{"type":"hello","appVersion":"2.4.0","protocol":\#(HelperProtocol.version),"features":["stream-identity"]}"#)
  try await eventually { !app.received("welcome").isEmpty }
  #expect(app.received("welcome").first?["features"] as? [String] == ["stream-identity", "consent-panel", "remote-pair"])
  app.send(config)
  try await eventually { h.runtime.ownDeviceId == "studio" }
  #expect(h.runtime.signs && h.runtime.appPresent)

  let fields = HelperSignFields(fingerprint: "sha-256 AB:CD", peerDeviceId: "air", role: .publisher, sessionId: "s1")
  async let signed = h.runtime.sign(fields)
  try await eventually { !app.received("sign-request").isEmpty }
  let request = try #require(app.received("sign-request").first)
  #expect((request["fields"] as? [String: String]) == ["fingerprint": "sha-256 AB:CD", "peerDeviceId": "air", "role": "publisher", "sessionId": "s1"])
  let key = String(repeating: "A", count: 43), sig = String(repeating: "B", count: 86)
  app.send(#"{"type":"sign-result","requestId":\#(request["requestId"] as! Int),"identity":{"publicKey":"\#(key)","sig":"\#(sig)","v":1}}"#)
  #expect(await signed == StreamIdentity(publicKey: key, sig: sig))

  // A viewer met for the first time is pinned here and handed to the app to keep.
  #expect(h.runtime.check(peer: "air", key: key) == .new)
  h.runtime.pin(peer: "air", key: key)
  #expect(h.runtime.check(peer: "air", key: key) == .match)
  #expect(h.runtime.check(peer: "air", key: nil) == .downgrade)
  try await eventually { app.received("peer-identity").first?["publicKey"] as? String == key }

  app.close()
  try await eventually { !h.runtime.hasApp }
  #expect(!h.runtime.appPresent)
  #expect(await h.runtime.sign(fields) == nil)
}

@Test func anAppFromBeforeIdentitiesIsNeverAskedToSign() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  #expect(h.runtime.appPresent && !h.runtime.signs)
  #expect(await h.runtime.sign(HelperSignFields(fingerprint: "sha-256 AB:CD", peerDeviceId: "air", role: .viewer, sessionId: "s")) == nil)
  #expect(app.received("sign-request").isEmpty)
}

@Test func tellsTheViewerToShowItsDigitsWhenTheAppComparesThem() async throws {
  final class Shown: @unchecked Sendable { var count = 0 }
  let shown = Shown()
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try #require(AppClient(path: h.path))
  app.send(#"{"type":"hello","appVersion":"2.4.0","protocol":\#(HelperProtocol.version),"features":["stream-identity"]}"#)
  try await eventually { !app.received("welcome").isEmpty }
  let identity = ConsentIdentity(pairingCode: "503091", peerKey: "K", status: "verified")
  async let answer = h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "Air", credential: nil, identity: identity,
                                              onCode: { shown.count += 1 })
  try await eventually { !app.received("consent-request").isEmpty }
  let request = try #require(app.received("consent-request").first)
  #expect((request["identity"] as? [String: String])?["pairingCode"] == "503091")
  let id = request["requestId"] as! Int
  app.send(#"{"type":"consent-progress","requestId":\#(id),"state":"confirm-code"}"#)
  try await eventually { shown.count == 1 }
  app.send(#"{"type":"consent-result","requestId":\#(id),"granted":true}"#)
  #expect(await answer == .init(granted: true, credential: nil))
}

@Test func stopEndsEverySessionAndExits() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  app.send(#"{"type":"stop"}"#)
  try await eventually { h.exits.exited == [0] }
  #expect(h.sessions.ended == ["all:app_quit"])
}

@Test func keepsSessionsWhileTheAppRestartsButNotForever() async throws {
  let h = try Harness(grace: 1.5)
  defer { h.runtime.shutdown() }
  h.sessions.setLive([.init(id: "s1", source: nil, startedAt: 1, viewerName: "Air")])
  let app = try await h.attach()
  app.send(#"{"type":"keep"}"#)
  app.close()
  try await Task.sleep(for: .milliseconds(100))
  _ = try await h.attach() // the new app is back in time
  try await Task.sleep(for: .milliseconds(1700))
  #expect(h.exits.exited.isEmpty)
  #expect(h.sessions.ended.isEmpty)

  let h2 = try Harness(grace: 0.1)
  defer { h2.runtime.shutdown() }
  let gone = try await h2.attach()
  gone.close()
  try await eventually { h2.exits.exited == [0] }
  #expect(h2.sessions.ended == ["all:app_gone"])
}

@Test func retiresOnceTheLastSessionEnds() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  h.sessions.setLive([.init(id: "s1", source: nil, startedAt: 1, viewerName: "Air")])
  let app = try await h.attach()
  app.send(#"{"type":"retire"}"#)
  try await Task.sleep(for: .milliseconds(100))
  #expect(h.exits.exited.isEmpty)
  app.send(#"{"type":"end-session","sessionId":"s1"}"#)
  try await eventually { h.exits.exited == [0] }
}

@Test func mirrorsPublishingSessionsToTheApp() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  h.sessions.setLive([.init(id: "s1", source: .init(kind: "window", name: "Xcode"), startedAt: 5, viewerName: "Air")])
  try await eventually { (app.received("publishing").last?["sessions"] as? [[String: Any]])?.first?["id"] as? String == "s1" }
}

@Test func cutsOffAnAppSendingAnOversizedLine() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await h.attach()
  app.write(Data(repeating: 0x61, count: HelperProtocol.maxLineBytes + 10))
  try await eventually { app.isClosed }
}

@Test func refusesToRunTwiceOnOneSocket() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let second = HelperRuntime(socketPath: h.path, helperVersion: "2.4.0", gateway: FakeGatewayConnector(),
                             sessions: FakeSessions(), exit: { _ in })
  #expect(throws: HelperError.alreadyRunning) { try second.start() }
}

private final class IndicatorRecorder: @unchecked Sendable {
  private let lock = NSLock()
  private var states: [HelperIndicator] = []
  func record(_ state: HelperIndicator) { lock.withLock { states.append(state) } }
  var last: HelperIndicator? { lock.withLock { states.last } }
}

@Test func showsWhoIsViewingInItsOwnMenuBarItemOnlyWhileTheAppIsAway() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let shown = IndicatorRecorder()
  h.runtime.onIndicator = { shown.record($0) }
  let app = try await h.attach()
  h.sessions.setLive([.init(id: "s1", source: nil, startedAt: 1, viewerName: "Air")])
  try await eventually { shown.last?.sessions.map(\.id) == ["s1"] }
  #expect(shown.last?.visible == false) // the app's own indicator shows it
  app.close()
  try await eventually { shown.last?.visible == true }
  #expect(shown.last?.sessions.map(\.viewerName) == ["Air"])
  _ = try await h.attach()
  try await eventually { shown.last?.visible == false }
}

@Test func disconnectsAViewerFromItsMenuBarItem() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let shown = IndicatorRecorder()
  h.runtime.onIndicator = { shown.record($0) }
  h.sessions.setLive([.init(id: "s1", source: nil, startedAt: 1, viewerName: "Air"),
                      .init(id: "s2", source: nil, startedAt: 2, viewerName: "iPad")])
  try await eventually { shown.last?.visible == true }
  h.runtime.endSession("s1")
  try await eventually { shown.last?.sessions.map(\.id) == ["s2"] }
  #expect(h.sessions.ended == ["s1"])
}

private func signingApp(_ h: Harness) async throws -> AppClient {
  let app = try #require(AppClient(path: h.path))
  app.send(#"{"type":"hello","appVersion":"2.4.0","protocol":\#(HelperProtocol.version),"features":["stream-identity"]}"#)
  try await eventually { !app.received("welcome").isEmpty }
  return app
}

@Test func cancelsTheAppsDialogWhenTheSessionItAskedForEnds() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await signingApp(h)
  let asking = Task { await h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "Air", credential: nil) }
  try await eventually { !app.received("consent-request").isEmpty }
  let id = try #require(app.received("consent-request").first?["requestId"] as? Int)
  asking.cancel()
  #expect(await asking.value == .init(granted: false, credential: nil))
  try await eventually { app.received("consent-cancel").first?["requestId"] as? Int == id }
  // An answer arriving now is for nobody.
  app.send(#"{"type":"consent-result","requestId":\#(id),"granted":true}"#)
}

@Test func asksTheAppAboutSimulatorsApartFromTheDesktop() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await signingApp(h)
  async let answer = h.runtime.requestConsent(viewerDeviceId: "air", viewerName: "Air", credential: nil, scope: "simulator")
  try await eventually { !app.received("consent-request").isEmpty }
  let request = try #require(app.received("consent-request").first)
  #expect(request["scope"] as? String == "simulator")
  app.send(#"{"type":"consent-result","requestId":\#(request["requestId"] as! Int),"granted":true}"#)
  #expect(await answer == .init(granted: true, credential: nil))
}

@Test func tellsTheAppOfAKeyItsViewerTrustedAgain() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let app = try await signingApp(h)
  let old = String(repeating: "A", count: 43), new = String(repeating: "C", count: 43)
  app.send(#"{"type":"peer-identities","identities":{"mini":{"pinnedAt":1,"publicKey":"\#(old)","verified":"tofu"}}}"#)
  try await eventually { h.runtime.check(peer: "mini", key: old) == .match }
  h.runtime.trustAgain(peer: "mini", key: new)
  #expect(h.runtime.check(peer: "mini", key: new) == .match)
  try await eventually { app.received("peer-identity").first?["verified"] as? String == "code" }
  #expect(app.received("peer-identity").first?["publicKey"] as? String == new)
}

@Test func handsBackOnlyCredentialsIssuedWhileTheAppWasAway() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  let first = try await h.attach()
  // What an older app kept, from before identities: the helper only holds it for the viewer apps.
  first.send(#"{"type":"viewer-credentials","credentials":{"air":"old-one"}}"#)
  try await eventually { h.runtime.viewerCredential(for: "air") == "old-one" }
  first.close()
  try await eventually { !h.runtime.hasApp }
  // The updated app forgot it (revoke-all): the helper must not hand it back as new.
  let second = try await h.attach()
  second.send(#"{"type":"viewer-credentials","credentials":{}}"#)
  try await Task.sleep(for: .milliseconds(200))
  #expect(second.received("viewer-credential").isEmpty)
  #expect(h.runtime.viewerCredential(for: "air") == nil)
}

@Test func showsTheAppsConsentPanelAndClosesEveryOneWhenTheAppLeaves() async throws {
  let h = try Harness()
  defer { h.runtime.shutdown() }
  final class Commands: @unchecked Sendable {
    let lock = NSLock()
    var all: [ConsentPanelCommand] = []
    func add(_ command: ConsentPanelCommand) { lock.withLock { all.append(command) } }
    var list: [ConsentPanelCommand] { lock.withLock { all } }
  }
  let commands = Commands()
  h.runtime.onConsentPanel = { commands.add($0) }
  let app = try await h.attach()
  app.send(#"{"type":"consent-show","requestId":5,"content":{"actions":[{"choice":"deny","label":"Deny","tone":"quiet"}],"detail":"d","expiresAt":1,"eyebrow":"e","here":"laptop","message":"m","platform":"mac","timer":"{s}","viewerChanged":false,"windowTitle":"w"}}"#)
  try await eventually { commands.list.count == 1 }
  guard case let .show(id, content) = commands.list[0] else { Issue.record("not shown"); return }
  #expect(id == 5 && content.message == "m" && content.code == nil)

  h.runtime.answerConsentPanel(5, choice: "deny")
  try await eventually { !app.received("consent-answer").isEmpty }
  #expect(app.received("consent-answer").first?["choice"] as? String == "deny")

  app.send(#"{"type":"consent-dismiss","requestId":5}"#)
  try await eventually { commands.list.count == 2 }
  #expect(commands.list[1] == .dismiss(requestId: 5))
  app.close()
  try await eventually { commands.list.count == 3 }
  #expect(commands.list[2] == .dismissAll)
}
