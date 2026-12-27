import Foundation
import StreamGateway
import StreamLink
import StreamPublisher
import Testing
@testable import StreamHelper

/// Plays Device Gateway between a viewing helper ("studio") and a publishing one ("air") in one process.
private final class FakeRelay: @unchecked Sendable {
  var viewers: HelperViewers!
  var sessions: HelperSessions!
  private let lock = NSLock()
  private var _kinds: [String] = []
  var kinds: [String] { lock.withLock { _kinds } }

  private func delivery(_ signal: StreamSignal, from: String, ice: Bool = false) -> StreamSignalDelivery {
    var object: [String: Any] = ["kind": signal.kind, "sessionId": signal.sessionId, "fromDeviceId": from]
    if let payload = signal.payload, let data = try? JSONEncoder().encode(payload) { object["payload"] = try? JSONSerialization.jsonObject(with: data) }
    if ice { object["iceServers"] = [[String: Any]]() }
    let data = try! JSONSerialization.data(withJSONObject: object)
    return try! JSONDecoder().decode(StreamSignalDelivery.self, from: data)
  }

  func fromViewer(_ signal: StreamSignal) {
    lock.withLock { _kinds.append("v:\(signal.kind)") }
    if signal.kind == "open" {
      sessions.handle(delivery(signal, from: "studio", ice: true))
      var ice = signal; ice.kind = "ice_servers"
      viewers.handle(delivery(ice, from: "air", ice: true))
      return
    }
    sessions.handle(delivery(signal, from: "studio"))
  }

  func fromPublisher(_ signal: StreamSignal) {
    lock.withLock { _kinds.append("p:\(signal.kind)") }
    viewers.handle(delivery(signal, from: "air"))
  }
}

private final class Received: @unchecked Sendable {
  private let lock = NSLock()
  private var frames: [ViewerLinkFrame] = []
  func add(_ frame: ViewerLinkFrame) { lock.withLock { frames.append(frame) } }
  var all: [ViewerLinkFrame] { lock.withLock { frames } }
  var messages: [ViewerLinkMessage] {
    all.compactMap { if case let .message(data) = $0 { try? JSONDecoder().decode(ViewerLinkMessage.self, from: data) } else { nil } }
  }
  var keyframes: Int { all.filter { if case let .video(v) = $0 { v.key } else { false } }.count }
}

@Test func aViewerAppOpensAnotherMacAndGetsItsDesktop() async throws {
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _ in ConsentResult(granted: true, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }

  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "test.app")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()

  app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  let hello = #"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true}}"#
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(hello.utf8))).frame())
  try await eventually(10) { received.messages.contains { $0.type == "control" && String(data: $0.message!.data, encoding: .utf8)!.contains("sources") } }
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"select","source":{"kind":"display"}}"#.utf8))).frame())
  try await eventually(15) { received.keyframes > 0 }
  #expect(received.messages.contains { $0.type == "state" && $0.state == "connected" })
  #expect(received.messages.contains { $0.type == "link" })

  // The viewer app lets go: the publisher hears close and its session ends.
  app.close()
  try await eventually(5) { relay.kinds.contains("v:close") }
  try await eventually(5) { sessions.publishing.isEmpty }
}

@Test func aSecondViewerAppJoinsTheSameMacInsteadOfOpeningAgain() async throws {
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  let sessions = HelperSessions(send: { relay.fromPublisher($0) })
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let first = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "a")))
  let second = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "b")))
  let a = Received(), b = Received()
  first.onFrame = { a.add($0) }; second.onFrame = { b.add($0) }
  first.start(); second.start()
  first.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually { relay.kinds.filter { $0 == "v:open" }.count == 1 }
  second.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually { b.messages.contains { $0.type == "state" } }
  try await Task.sleep(for: .milliseconds(200))
  #expect(relay.kinds.filter { $0 == "v:open" }.count == 1)
  // Only when the last one closes does the session end.
  first.close()
  try await Task.sleep(for: .milliseconds(200))
  #expect(!relay.kinds.contains("v:close"))
  second.close()
  try await eventually { relay.kinds.contains("v:close") }
}

@Test func aRejectReachesTheViewerAppWithItsReason() async throws {
  final class Opened: @unchecked Sendable { let lock = NSLock(); var signal: StreamSignal? }
  let opened = Opened()
  let viewers = HelperViewers(send: { signal in opened.lock.withLock { if signal.kind == "open" { opened.signal = signal } } })
  defer { viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "c")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()
  app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually { opened.lock.withLock { opened.signal != nil } }
  let id = opened.lock.withLock { opened.signal!.sessionId }
  #expect(viewers.owns(id))
  viewers.handle(try JSONDecoder().decode(StreamSignalDelivery.self, from: Data(#"{"kind":"reject","sessionId":"\#(id)","fromDeviceId":"air","payload":{"reason":"busy"}}"#.utf8)))
  try await eventually { received.messages.contains { $0.state == "ended" && $0.reason == "busy" } }
  #expect(!viewers.owns(id))
}
