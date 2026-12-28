import Foundation
import StreamLink
import Testing
@testable import StreamHelper

final class FakeKeyTap: KeyTap, @unchecked Sendable {
  var listen: Bool
  var post: Bool
  var starts = true
  private(set) var started: [pid_t] = []
  private(set) var stopped = 0
  private(set) var requested = 0
  init(listen: Bool = true, post: Bool = true) { self.listen = listen; self.post = post }
  var hasListenAccess: Bool { listen }
  var hasPostAccess: Bool { post }
  func requestAccess() { requested += 1 }
  func start(target: pid_t) -> Bool { guard starts else { return false }; started.append(target); return true }
  func stop() { stopped += 1 }
}

@Test func aLiveViewerTakesTheSystemKeysAndGivesThemBack() {
  let tap = FakeKeyTap()
  let keys = SystemKeys(tap: tap)
  #expect(keys.want(owner: 1, pid: 42) == .taken)
  #expect(tap.started == [42])
  keys.release(owner: 1)
  #expect(tap.stopped == 1)
}

@Test func theViewerThatComesToTheFrontTakesThemOver() {
  let tap = FakeKeyTap()
  let keys = SystemKeys(tap: tap)
  _ = keys.want(owner: 1, pid: 42)
  _ = keys.want(owner: 2, pid: 43)
  #expect(tap.started == [42, 43])
  // The first one letting go late (its resign arrives after the other's key) changes nothing.
  keys.release(owner: 1)
  #expect(tap.stopped == 1)
  keys.release(owner: 2)
  #expect(tap.stopped == 2)
}

@Test func withoutPermissionItAsksMacOSOnceAndNamesWhatIsMissing() {
  let tap = FakeKeyTap(listen: false, post: false)
  let keys = SystemKeys(tap: tap)
  #expect(keys.want(owner: 1, pid: 42) == .refused(missing: "inputMonitoring"))
  #expect(keys.want(owner: 1, pid: 42) == .refused(missing: "inputMonitoring"))
  #expect(tap.requested == 1)
  tap.listen = true
  #expect(keys.want(owner: 1, pid: 42) == .refused(missing: "accessibility"))
  #expect(tap.started.isEmpty)
}

@Test func bothAllowedButNotYetInEffectAsksForARestart() {
  let tap = FakeKeyTap()
  tap.starts = false
  #expect(SystemKeys(tap: tap).want(owner: 1, pid: 42) == .refused(missing: "restart"))
}

@Test func allowingFromTheViewerGuidesToThePermissionOrRestartsLobeHub() async throws {
  final class Asked: @unchecked Sendable { var missing: [String] = [] }
  let asked = Asked()
  let viewers = HelperViewers(send: { _ in })
  viewers.onAllowSystemKeys = { asked.missing.append($0) }
  defer { viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-a-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "test.allow")))
  app.start()
  app.send(ViewerLinkMessage(type: "allow-system-keys", missing: "inputMonitoring").frame())
  app.send(ViewerLinkMessage(type: "allow-system-keys", missing: "restart").frame())
  try await eventually(5) { asked.missing == ["inputMonitoring", "restart"] }
}

@Test func theAppIsToldToRestart() throws {
  let data = try JSONEncoder().encode(HelperToApp.restartApp)
  #expect(String(data: data, encoding: .utf8) == #"{"type":"restart-app"}"#)
}

@Test func aViewerAsksTheHelperForTheSystemKeysOverItsLink() async throws {
  let tap = FakeKeyTap()
  let viewers = HelperViewers(send: { _ in })
  viewers.systemKeys = SystemKeys(tap: tap)
  defer { viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-k-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "test.keys")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()

  app.send(ViewerLinkMessage(type: "system-keys", taken: true, pid: 4242).frame())
  try await eventually(5) { received.messages.contains { $0.type == "system-keys" && $0.taken == true } }
  #expect(tap.started == [4242])
  // A viewer that goes away gives the keys back.
  app.close()
  try await eventually(5) { tap.stopped == 1 }
}
