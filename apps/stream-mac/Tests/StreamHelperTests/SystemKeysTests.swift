import Foundation
import StreamLink
import StreamProtocol
import Testing
@testable import StreamHelper

final class FakeKeyTap: KeyTap, @unchecked Sendable {
  var answer: KeyTapStart = .started
  private(set) var started: [pid_t] = []
  private(set) var tries = 0
  private(set) var stopped = 0
  private(set) var requested = 0
  private(set) var gestures: [Bool] = []
  var onGesture: ((InputMessage.Gesture) -> Void)?
  func start(target: pid_t, gestures: Bool) -> KeyTapStart {
    tries += 1
    if answer == .started { started.append(target); self.gestures.append(gestures) }
    return answer
  }
  func stop() { stopped += 1 }
  func requestAccess() { requested += 1 }
}

/// Runs what is scheduled when told to.
final class ManualClock: @unchecked Sendable {
  var pending: [() -> Void] = []
  func after(_: TimeInterval, _ work: @escaping () -> Void) { pending.append(work) }
  func tick() { let now = pending; pending = []; now.forEach { $0() } }
}

@Test func aLiveViewerTakesTheSystemKeysAndGivesThemBack() {
  let tap = FakeKeyTap()
  let keys = SystemKeys(tap: tap, after: { _, _ in })
  #expect(keys.want(owner: 1, pid: 42) == .taken)
  #expect(tap.started == [42])
  keys.release(owner: 1)
  #expect(tap.stopped == 1)
}

@Test func theViewerThatComesToTheFrontTakesThemOver() {
  let tap = FakeKeyTap()
  let keys = SystemKeys(tap: tap, after: { _, _ in })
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
  let tap = FakeKeyTap()
  tap.answer = .refused(missing: "inputMonitoring")
  let keys = SystemKeys(tap: tap, after: { _, _ in })
  #expect(keys.want(owner: 1, pid: 42) == .refused(missing: "inputMonitoring"))
  #expect(keys.want(owner: 1, pid: 42) == .refused(missing: "inputMonitoring"))
  #expect(tap.requested == 1)
}

/// macOS tells a running process about Input Monitoring only after a restart: each try is a new
/// process, so allowing it is enough.
@Test func onceAllowedTheKeysArriveWithoutARestart() {
  let tap = FakeKeyTap()
  tap.answer = .refused(missing: "inputMonitoring")
  let clock = ManualClock()
  let keys = SystemKeys(tap: tap, after: clock.after)
  var changes: [SystemKeys.Answer] = []
  keys.onChange = { _, answer in changes.append(answer) }
  _ = keys.want(owner: 1, pid: 42)
  clock.tick()
  #expect(changes.isEmpty)
  tap.answer = .refused(missing: "accessibility")
  clock.tick()
  tap.answer = .started
  clock.tick()
  #expect(changes == [.refused(missing: "accessibility"), .taken])
  #expect(tap.started == [42])
  // Taken: no more tries.
  let tries = tap.tries
  clock.tick()
  #expect(tap.tries == tries)
}

@Test func aWindowThatGoesAwayStopsTrying() {
  let tap = FakeKeyTap()
  tap.answer = .refused(missing: "inputMonitoring")
  let clock = ManualClock()
  let keys = SystemKeys(tap: tap, after: clock.after)
  _ = keys.want(owner: 1, pid: 42)
  keys.release(owner: 1)
  let tries = tap.tries
  tap.answer = .started
  clock.tick()
  #expect(tap.tries == tries)
}

@Test func allowingFromTheViewerGuidesToThePermission() async throws {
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
  try await eventually(5) { asked.missing == ["inputMonitoring"] }
}

@Test func aViewerAsksTheHelperForTheSystemKeysOverItsLink() async throws {
  let tap = FakeKeyTap()
  tap.answer = .refused(missing: "inputMonitoring")
  let viewers = HelperViewers(send: { _ in })
  viewers.systemKeys = SystemKeys(tap: tap, retryEvery: 0.05, after: { delay, work in viewers.queue.asyncAfter(deadline: .now() + delay, execute: work) })
  defer { viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-k-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "test.keys")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()

  app.send(ViewerLinkMessage(type: "system-keys", taken: true, pid: 4242).frame())
  try await eventually(5) { received.messages.contains { $0.type == "system-keys" && $0.taken == false && $0.missing == "inputMonitoring" } }
  // Allowed in System Settings: the window hears so without asking again.
  viewers.queue.sync { tap.answer = .started }
  try await eventually(5) { received.messages.contains { $0.type == "system-keys" && $0.taken == true } }
  #expect(tap.started == [4242])
  // A viewer that goes away gives the keys back.
  app.close()
  try await eventually(5) { tap.stopped >= 1 }
}
