import AppKit
import Foundation
import StreamGateway
import StreamLink
import StreamPublisher
import StreamProtocol
import Testing
@testable import StreamHelper

@Test func viewerGetsBothIceEndpointsBeforeOpeningCapture() async throws {
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }

  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "test.app")))
  defer { app.close() }
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()

  app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  try await eventually(5) {
    received.messages.contains { $0.type == "stats" && $0.network?.local == "127.0.0.1" && $0.network?.remote == "127.0.0.1" }
  }
}

@Test func aViewerAppOpensAnotherMacAndGetsItsDesktop() async throws {
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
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
  try await eventually(5) {
    received.messages.contains {
      guard let data = $0.message?.data, case let .encoder(report) = StreamProtocol.parseControl(data) else { return false }
      return report.video != nil && report.ceiling != nil
    }
  }
  #expect(received.messages.contains { $0.type == "state" && $0.state == "connected" })
  #expect(received.messages.contains { $0.type == "link" })

  #expect(viewers.isShowing)

  // The viewer app lets go: the publisher hears close and its session ends.
  app.close()
  try await eventually(5) { relay.kinds.contains("v:close") }
  try await eventually(5) { sessions.publishing.isEmpty }
  try await eventually(5) { !viewers.isShowing }
}

@Test func aMacAllowedFromNowOnLetsTheNativeViewerInWithoutAsking() async throws {
  final class Seen: @unchecked Sendable { var asked: [String?] = []; var saved: [String] = [] }
  let seen = Seen()
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  // What the app keeps for this device: the credential "air" issued it last time.
  viewers.credential = { $0 == "air" ? "kept-credential" : nil }
  viewers.onCredential = { deviceId, credential in seen.saved.append("\(deviceId) \(credential)") }
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, credential, _, _ in
    seen.asked.append(credential)
    return ConsentResult(granted: true, credential: "new-credential")
  }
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
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"select","source":{"kind":"display"}}"#.utf8))).frame())
  try await eventually(15) { !seen.asked.isEmpty && !seen.saved.isEmpty }
  // The viewer app's hello had none: the helper added the kept one, and keeps what the Mac issues.
  #expect(seen.asked == ["kept-credential"])
  #expect(seen.saved == ["air new-credential"])
  #expect(!received.messages.contains { $0.type == "control" && String(data: $0.message!.data, encoding: .utf8)!.contains("new-credential") })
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
  // With the session's id, for the viewer to show beside the code and find in the helper's log.
  #expect(received.messages.contains { $0.state == "ended" && $0.sessionId == id })
  #expect(!viewers.owns(id))
}

/// A Swift publisher on loopback offering to a viewer opened with or without relay-only; what the
/// viewer sent back and whether the two connected.
private func negotiate(relayOnly: Bool) async throws -> (connected: Bool, sent: [String]) {
  final class Box: @unchecked Sendable { let lock = NSLock(); var sessionId: String?; var sent: [String] = []; var connected = false }
  let box = Box()
  let publisher = try #require(PublisherSession(iceServers: [], bindAddress: "127.0.0.1"))
  defer { publisher.close() }
  let viewers = HelperViewers(send: { signal in
    box.lock.withLock {
      if signal.kind == "open" { box.sessionId = signal.sessionId }
      let sdp = signal.payload?["sdp"]?.string, candidate = signal.payload?["candidate"]?.string
      box.sent.append(contentsOf: (sdp ?? candidate ?? "").components(separatedBy: "\r\n").filter { $0.contains("candidate:") })
    }
    if signal.kind == "answer", let sdp = signal.payload?["sdp"]?.string { publisher.setRemoteDescription(sdp: sdp, type: "answer") }
    if signal.kind == "candidate", let c = signal.payload?["candidate"]?.string, let mid = signal.payload?["mid"]?.string {
      publisher.addRemoteCandidate(c, mid: mid)
    }
  })
  viewers.bindAddress = "127.0.0.1"
  defer { viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "relay-only")))
  defer { app.close() }
  app.start()
  app.send(ViewerLinkMessage(type: "open", deviceId: "air", relayOnly: relayOnly ? true : nil).frame())
  try await eventually { box.lock.withLock { box.sessionId != nil } }
  let id = box.lock.withLock { box.sessionId! }
  @Sendable func deliver(_ kind: String, _ payload: [String: String]) {
    var object: [String: Any] = ["kind": kind, "sessionId": id, "fromDeviceId": "air", "payload": payload]
    if kind == "ice_servers" { object["iceServers"] = [[String: Any]](); object.removeValue(forKey: "payload") }
    viewers.handle(try! JSONDecoder().decode(StreamSignalDelivery.self, from: JSONSerialization.data(withJSONObject: object)))
  }
  deliver("ice_servers", [:])
  publisher.onLocalDescription = { sdp, type in deliver(type, ["sdp": sdp, "type": type]) }
  publisher.onLocalCandidate = { candidate, mid in deliver("candidate", ["candidate": candidate, "mid": mid]) }
  publisher.onState = { state in if state == "connected" { box.lock.withLock { box.connected = true } } }
  publisher.start()
  try? await eventually(4) { box.lock.withLock { box.connected } }
  return box.lock.withLock { (box.connected, box.sent) }
}

@Test func relayOnlyLetsNoDirectAddressThroughEitherWay() async throws {
  let direct = try await negotiate(relayOnly: false)
  #expect(direct.connected) // the same two meet directly without it
  #expect(direct.sent.contains { $0.contains("typ host") })
  let relayed = try await negotiate(relayOnly: true)
  #expect(!relayed.connected) // no TURN here, so they cannot meet at all
  #expect(relayed.sent.isEmpty)
}

@Test func aViewerBlockedFromTheLocalNetworkSaysSoInsteadOfWaitingForTheTimeout() async throws {
  final class Box: @unchecked Sendable { let lock = NSLock(); var opened: [String] = []; var kinds: [String] = []; var denied = 0 }
  let box = Box()
  let viewers = HelperViewers(send: { signal in box.lock.withLock { box.kinds.append(signal.kind); if signal.kind == "open" { box.opened.append(signal.sessionId) } } },
                              timing: .init(connectTimeout: 30, disconnectGrace: 10, localNetworkGrace: 0.2))
  viewers.onLocalNetworkDenied = { box.lock.withLock { box.denied += 1 } }
  defer { viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  func open(_ device: String, ice: [[String: Any]]) async throws -> (FrameSocket, Received) {
    let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "ln-\(device)")))
    let received = Received()
    app.onFrame = { received.add($0) }
    app.start()
    app.send(ViewerLinkMessage(type: "open", deviceId: device).frame())
    try await eventually { box.lock.withLock { box.opened.count } == (device == "air" ? 1 : 2) }
    let id = box.lock.withLock { box.opened.last! }
    let object: [String: Any] = ["kind": "ice_servers", "sessionId": id, "fromDeviceId": device, "iceServers": ice]
    viewers.handle(try JSONDecoder().decode(StreamSignalDelivery.self, from: JSONSerialization.data(withJSONObject: object)))
    try await eventually { received.messages.contains { $0.state == "connecting" } }
    return (app, received)
  }
  let (directApp, direct) = try await open("air", ice: [])
  // With a TURN relay the session can still get through: it keeps trying.
  let (relayedApp, relayed) = try await open("mini", ice: [["urls": ["turn:127.0.0.1:3478"], "username": "u", "credential": "c"]])
  defer { directApp.close(); relayedApp.close() }
  viewers.libraryLogged("rtc::impl::IceTransport::LogCallback@391: juice: Send failed, errno=65")
  try await eventually(3) { direct.messages.contains { $0.state == "ended" && $0.reason == "local_network_denied" } }
  #expect(box.lock.withLock { box.kinds.contains("close") && box.denied == 1 })
  try await Task.sleep(for: .milliseconds(400))
  #expect(!relayed.messages.contains { $0.state == "ended" })
}

/// Windows of our own to stream (LobeHubTestWindows), never the person's.
private final class TestWindows: @unchecked Sendable {
  let process = Process()
  private let input = Pipe()
  private(set) var ids: [Int] = []

  private let lock = NSLock()
  private var opened: [Int] = []

  init(count: Int, executable: URL? = nil) throws {
    let binary = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent(".build/debug/LobeHubTestWindows")
    process.executableURL = executable ?? binary
    process.arguments = ["--count", "\(count)"]
    let output = Pipe()
    process.standardOutput = output
    process.standardInput = input
    try process.run()
    let reader = output.fileHandleForReading
    var buffer = Data()
    while !buffer.contains(0x0A) { buffer.append(reader.availableData) }
    let first = buffer.prefix(while: { $0 != 0x0A })
    let object = try JSONSerialization.jsonObject(with: first) as? [String: Any]
    ids = ((object?["windows"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? Int }
    let rest = Data(buffer.drop(while: { $0 != 0x0A }).dropFirst())
    Thread.detachNewThread { [weak self] in
      var pending = rest
      while true {
        while let newline = pending.firstIndex(of: 0x0A) {
          let line = pending[pending.startIndex..<newline]
          pending.removeSubrange(pending.startIndex...newline)
          if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let id = object["opened"] as? Int {
            self?.lock.withLock { self?.opened.append(id) }
          }
        }
        let chunk = reader.availableData
        if chunk.isEmpty { return }
        pending.append(chunk)
      }
    }
  }

  /// Windows opened after the start ("new", "panel"), in order.
  var openedLater: [Int] { lock.withLock { opened } }

  func send(_ command: String) { input.fileHandleForWriting.write(Data("\(command)\n".utf8)) }
  func close(_ id: Int) { send("close \(id)") }
  func stop() { process.terminate() }
}

private func windowFrames(_ received: Received, _ windowId: UInt32) -> [ViewerLinkVideo] {
  received.all.compactMap { if case let .windowVideo(id, video) = $0, id == windowId { video } else { nil } }
}

@Test func twoAppsEachOpenAWindowAndGetOnlyItsFrames() async throws {
  let windows = try TestWindows(count: 2)
  defer { windows.stop() }
  try #require(windows.ids.count == 2)
  let (w1, w2) = (UInt32(windows.ids[0]), UInt32(windows.ids[1]))
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  func connect(_ label: String) throws -> (FrameSocket, Received) {
    let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: label)))
    let received = Received()
    app.onFrame = { received.add($0) }
    app.start()
    return (app, received)
  }
  func control(_ json: String) -> ViewerLinkFrame { ViewerLinkMessage(type: "control", message: JSONObject(Data(json.utf8))).frame() }
  let (a, ra) = try connect("proxy-a")
  let (b, rb) = try connect("proxy-b")
  defer { a.close(); b.close() }

  a.send(ViewerLinkMessage(type: "open", deviceId: "air", main: false).frame())
  try await eventually(15) { ra.messages.contains { $0.type == "control-open" } }
  a.send(control(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true},"windows":true}"#))
  a.send(control(#"{"type":"open-window","windowId":\#(w1)}"#))
  try await eventually(15) { windowFrames(ra, w1).contains { $0.key } }

  b.send(ViewerLinkMessage(type: "open", deviceId: "air", main: false).frame())
  try await eventually(10) { rb.messages.contains { $0.type == "control-open" } }
  b.send(control(#"{"type":"open-window","windowId":\#(w2)}"#))
  try await eventually(15) { windowFrames(rb, w2).contains { $0.key } }

  #expect(windowFrames(ra, w2).isEmpty)
  #expect(windowFrames(rb, w1).isEmpty)
  // Neither app shows the selected source, and none was selected.
  #expect(!ra.all.contains { if case .video = $0 { true } else { false } })

  // The window closes on the streamed Mac: the app showing it hears so.
  windows.close(Int(w1))
  try await eventually(5) {
    ra.messages.contains { $0.type == "control" && String(decoding: $0.message!.data, as: UTF8.self).contains("window-closed") }
  }
}

@Test func aWindowListGoesToTheAppThatAskedAndAPopOutBringsTheAppsIcon() async throws {
  let windows = try TestWindows(count: 1)
  defer { windows.stop() }
  let w1 = UInt32(try #require(windows.ids.first))
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let popOuts = PopOuts()
  viewers.onPopOut = { popOuts.add($0) }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  func connect(_ label: String) throws -> (FrameSocket, Received) {
    let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: label)))
    let received = Received()
    app.onFrame = { received.add($0) }
    app.start()
    return (app, received)
  }
  func control(_ json: String) -> ViewerLinkFrame { ViewerLinkMessage(type: "control", message: JSONObject(Data(json.utf8))).frame() }
  func lists(_ received: Received) -> Int {
    received.messages.filter { $0.type == "control" && String(decoding: $0.message!.data, as: UTF8.self).contains(#""type":"windows""#) }.count
  }
  let (a, ra) = try connect("whole")
  let (b, rb) = try connect("proxy")
  defer { a.close(); b.close() }
  a.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { ra.messages.contains { $0.type == "control-open" } }
  b.send(ViewerLinkMessage(type: "open", deviceId: "air", main: false).frame())
  try await eventually(10) { rb.messages.contains { $0.type == "control-open" } }
  b.send(control(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true},"windows":true}"#))
  b.send(control(#"{"type":"open-window","windowId":\#(w1)}"#)) // asks for consent, granted
  try await eventually(15) { windowFrames(rb, w1).contains { $0.key } }

  b.send(control(#"{"type":"list-windows"}"#))
  try await eventually(5) { lists(rb) == 1 }
  try await Task.sleep(for: .milliseconds(300))
  #expect(lists(ra) == 0)
  // With where each window is and the display they are on, for the outline mode.
  let list = rb.messages.compactMap { message -> ControlMessage.Windows? in
    guard message.type == "control", let data = message.message?.data, case let .windows(list)? = StreamProtocol.parseControl(data) else { return nil }
    return list
  }.first
  #expect(list?.display != nil)
  #expect(list?.windows.first { $0.id == Int(w1) }?.frame != nil)

  b.send(ViewerLinkMessage(type: "pop-out", windowId: Int(w1), bundleId: "com.apple.finder", appName: "Finder", name: "Air").frame())
  try await eventually(5) { !popOuts.all.isEmpty }
  let popOut = try #require(popOuts.all.first)
  #expect(popOut.deviceId == "air" && popOut.macName == "Air" && popOut.bundleId == "com.apple.finder" && popOut.windowId == Int(w1))
  #expect(popOut.icon.map { $0.starts(with: [0x89, 0x50, 0x4e, 0x47]) } == true) // a PNG
}

private final class PopOuts: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [HelperViewers.PopOut] = []
  func add(_ item: HelperViewers.PopOut) { lock.withLock { items.append(item) } }
  var all: [HelperViewers.PopOut] { lock.withLock { items } }
}

/// Someone touching the streamed Mac once kept the viewer's windows behind, which looked broken.
@Test func theViewersWindowComesInFrontWhileSomeoneUsesTheStreamedMac() async throws {
  let windows = try TestWindows(count: 1)
  defer { windows.stop() }
  let w1 = UInt32(try #require(windows.ids.first))
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let raised = Raised()
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    var options = DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in UnpostedInput() })
    options.focusWindow = { raised.add($0) }
    return options
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "proxy")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()
  defer { app.close() }
  func send(_ type: String, _ json: String) { app.send(ViewerLinkMessage(type: type, message: JSONObject(Data(json.utf8))).frame()) }
  /// A pointer move of no distance: hardware input on this Mac that the publisher did not post.
  func touchThisMac() {
    let here = CGEvent(source: nil)?.location ?? .zero
    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: here, mouseButton: .left)?.post(tap: .cghidEventTap)
  }

  app.send(ViewerLinkMessage(type: "open", deviceId: "air", main: false).frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  send("control", #"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true},"windows":true}"#)
  send("control", #"{"type":"open-window","windowId":\#(w1)}"#)
  try await eventually(15) { windowFrames(received, w1).contains { $0.key } }

  raised.clear()
  touchThisMac()
  send("control", #"{"type":"focus-window","windowId":\#(w1)}"#)
  try await eventually(2) { raised.all == [w1] }

  raised.clear()
  touchThisMac()
  send("input", #"{"t":"mouse","s":1,"button":"left","phase":"down","x":0.5,"y":0.5,"windowId":\#(w1)}"#)
  try await eventually(2) { !raised.all.isEmpty }
  #expect(Set(raised.all) == [w1])
}

private final class Raised: @unchecked Sendable {
  private let lock = NSLock()
  private var ids: [UInt32] = []
  func add(_ id: UInt32) { lock.withLock { ids.append(id) } }
  func clear() { lock.withLock { ids = [] } }
  var all: [UInt32] { lock.withLock { ids } }
}

/// Takes the viewer's input without posting it to this Mac.
private final class UnpostedInput: PointerKeyboard {
  func move(x: Double, y: Double) {}
  func button(_ button: InputMessage.Mouse.Button, down: Bool, x: Double, y: Double) {}
  func wheel(dx: Double, dy: Double, x: Double, y: Double, phase: InputMessage.Wheel.Phase?, momentum: InputMessage.Wheel.Momentum?) {}
  func gesture(_ gesture: InputMessage.Gesture, x: Double, y: Double) {}
  func key(_ keyCode: UInt16, down: Bool) {}
  func close() {}
}

@Test func newWindowsOfAStreamedAppAreAnnouncedAndItsPanelsBelongToTheirWindow() async throws {
  let windows = try TestWindows(count: 1)
  defer { windows.stop() }
  let w1 = UInt32(try #require(windows.ids.first))
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "proxy")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()
  defer { app.close() }
  func control(_ json: String) -> ViewerLinkFrame { ViewerLinkMessage(type: "control", message: JSONObject(Data(json.utf8))).frame() }
  func opened() -> [ControlMessage.WindowOpened] {
    received.messages.compactMap { message -> ControlMessage.WindowOpened? in
      guard message.type == "control", let data = message.message?.data, case let .windowOpened(opened)? = StreamProtocol.parseControl(data) else { return nil }
      return opened
    }
  }
  app.send(ViewerLinkMessage(type: "open", deviceId: "air", main: false).frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  app.send(control(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true},"windows":true}"#))
  app.send(control(#"{"type":"open-window","windowId":\#(w1)}"#))
  try await eventually(15) { windowFrames(received, w1).contains { $0.key } }

  windows.send("new")
  try await eventually(10) { windows.openedLater.count == 1 }
  let second = windows.openedLater[0]
  try await eventually(10) { opened().contains { $0.window.id == second } }
  #expect(opened().first { $0.window.id == second }?.parentId == nil)

  windows.send("panel")
  try await eventually(10) { windows.openedLater.count == 2 }
  let panel = windows.openedLater[1]
  try await eventually(10) { opened().contains { $0.window.id == panel } }
  #expect(opened().first { $0.window.id == panel }?.parentId == Int(w1))

  // A short-lived popup can close before a proxy even asks for its video.
  func closed(_ id: Int) -> Bool {
    received.messages.contains { message in
      guard message.type == "control", let data = message.message?.data,
            case let .windowClosed(ref)? = StreamProtocol.parseControl(data) else { return false }
      return ref.windowId == id
    }
  }
  windows.close(panel)
  try await eventually(5) { closed(panel) }
  #expect(!closed(Int(w1)))

  // Where the windows are: on a virtual display, or in place where it cannot move them (a locked screen).
  #expect(received.messages.contains { $0.type == "control" && String(decoding: $0.message!.data, as: UTF8.self).contains("window-placement") })

  // The menu bar lists the window this viewer streams.
  try await eventually(10) { sessions.publishing.first?.windows?.isEmpty == false }

  // The person there takes the windows back: they stop streaming here.
  sessions.takeBackWindows()
  try await eventually(10) { closed(Int(w1)) }
}

/// The test windows as an app of its own bundle id, started from a temporary folder.
private final class BundledTestWindows: @unchecked Sendable {
  let bundleId = "com.lobehub.test.sound-\(UUID().uuidString.prefix(6).lowercased())"
  let windows: TestWindows
  private let dir: URL
  let app: URL

  init(installed: Bool) throws {
    // Launch Services won't resolve applications inside the system temporary directory by ID.
    let root = installed ? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")
                         : FileManager.default.temporaryDirectory
    dir = root.appendingPathComponent("lh-app-\(UUID().uuidString)")
    app = dir.appendingPathComponent("Sound Probe.app")
    try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
    let binary = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent(".build/debug/LobeHubTestWindows")
    try FileManager.default.copyItem(at: binary, to: app.appendingPathComponent("Contents/MacOS/Sound Probe"))
    (["CFBundleExecutable": "Sound Probe", "CFBundleIdentifier": bundleId, "CFBundlePackageType": "APPL"] as NSDictionary)
      .write(to: app.appendingPathComponent("Contents/Info.plist"), atomically: true)
    windows = try TestWindows(count: 1, executable: app.appendingPathComponent("Contents/MacOS/Sound Probe"))
  }

  func stop() {
    if windows.process.isRunning { windows.stop() }
    try? FileManager.default.removeItem(at: dir)
  }
}

private func withProxyPair(installed: Bool = false, _ body: (BundledTestWindows, UInt32, FrameSocket, Received, FrameSocket, Received) async throws -> Void) async throws {
  let probe = try BundledTestWindows(installed: installed)
  defer { probe.stop() }
  let w1 = UInt32(try #require(probe.windows.ids.first))
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  func connect(_ label: String, bundle: String) throws -> (FrameSocket, Received) {
    let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: label)))
    let received = Received()
    app.onFrame = { received.add($0) }
    app.start()
    app.send(ViewerLinkMessage(type: "open", deviceId: "air", main: false, bundleId: bundle).frame())
    return (app, received)
  }
  let (a, ra) = try connect("probe-proxy", bundle: probe.bundleId)
  defer { a.close() }
  try await eventually(15) { ra.messages.contains { $0.type == "control-open" } }
  let (b, rb) = try connect("other-proxy", bundle: "com.lobehub.test.other")
  defer { b.close() }
  try await eventually(10) { rb.messages.contains { $0.type == "control-open" } }
  a.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true},"windows":true}"#.utf8))).frame())
  try await body(probe, w1, a, ra, b, rb)
}

@Test func anAppsSoundGoesToThatAppsProxyOnly() async throws {
  try await withProxyPair { _, w1, a, ra, _, rb in
    func audio(_ received: Received) -> Int { received.all.filter { if case .audio = $0 { true } else { false } }.count }
    a.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"open-window","windowId":\#(w1)}"#.utf8))).frame())
    try await eventually(15) { windowFrames(ra, w1).contains { $0.key } }
    // The window's app gets an audio SSRC of its own, named for it.
    try await eventually(5) {
      ra.messages.contains { $0.type == "control" && String(decoding: $0.message!.data, as: UTF8.self).contains(#""type":"app-audio""#) }
    }
    // Its sound (silence, from a silent app) reaches its proxy and not the other app's.
    try await eventually(10) { audio(ra) > 5 }
    #expect(audio(rb) == 0)
  }
}

@Test func launchRepliesReachTheirOwnProxiesEvenWhenTheDesktopListsWindowsMeanwhile() {
  let session = HelperViewerSession(id: "test", peer: "mac", relayOnly: false)
  let slow = NSObject(), missing = NSObject(), desktop = NSObject()
  session.windowsAskers = [(ObjectIdentifier(slow), "slow"), (ObjectIdentifier(missing), "missing"), (ObjectIdentifier(desktop), nil)]
  #expect(session.takeAsker(for: "missing") == ObjectIdentifier(missing))
  #expect(session.takeAsker(for: nil) == ObjectIdentifier(desktop))
  #expect(session.takeAsker(for: "unrelated") == nil)
  #expect(session.takeAsker(for: "slow") == ObjectIdentifier(slow))
}

@Test func dockLaunchStartsAWindowOnlySessionAndReportsMissingAppsToTheirOwnProxy() async throws {
  try await withProxyPair(installed: true) { probe, w1, a, ra, b, rb in
    func launch(_ socket: FrameSocket, _ bundle: String) {
      let command = ControlMessage.launchApp(.init(bundleId: bundle))
      socket.send(ViewerLinkMessage(type: "control", message: JSONObject(StreamProtocol.encode(command))).frame())
    }
    func replies(_ received: Received) -> [ControlMessage.Windows] {
      received.messages.compactMap {
        guard let data = $0.message?.data, case let .windows(list) = StreamProtocol.parseControl(data) else { return nil }
        return list
      }
    }
    launch(a, probe.bundleId)
    try await eventually(10) { !replies(ra).isEmpty }
    let result = try #require(replies(ra).first)
    #expect(result.launchBundleId == probe.bundleId)
    #expect(result.windows.map(\.id) == [Int(w1)])
    let open = ControlMessage.openWindow(.init(windowId: Int(w1)))
    a.send(ViewerLinkMessage(type: "control", message: JSONObject(StreamProtocol.encode(open))).frame())
    try await eventually(15) { windowFrames(ra, w1).contains { $0.key } }
    launch(b, "com.lobehub.test.other")
    try await eventually(10) { !replies(rb).isEmpty }
    #expect(replies(rb).first?.launchFailure == .missing)
    #expect(replies(ra).count == 1)

    // Leave the temporary app installed, but quit its process. A second launch must return fresh IDs.
    // The fixture starts its executable directly, bypassing Launch Services.
    try #require(LSRegisterURL(probe.app as CFURL, true) == noErr)
    probe.windows.stop()
    try await eventually(5) { !probe.windows.process.isRunning }
    defer {
      for app in NSRunningApplication.runningApplications(withBundleIdentifier: probe.bundleId) { app.terminate() }
    }
    launch(a, probe.bundleId)
    try await eventually(15) { replies(ra).count == 2 }
    let reopened = try #require(replies(ra).last)
    #expect(reopened.launchFailure == nil)
    #expect(!reopened.windows.isEmpty)
    #expect(!reopened.windows.contains { $0.id == Int(w1) })

    for app in NSRunningApplication.runningApplications(withBundleIdentifier: probe.bundleId) { app.terminate() }
    try await eventually(5) { NSRunningApplication.runningApplications(withBundleIdentifier: probe.bundleId).isEmpty }
    try FileManager.default.removeItem(at: probe.app)
    launch(a, probe.bundleId)
    try await eventually(10) { replies(ra).count == 3 }
    #expect(replies(ra).last?.launchFailure == .missing)
  }
}

@Test func lateMenuMetadataCannotReviveAClosedVideoRoute() {
  let session = HelperViewerSession(id: "test", peer: "mac", relayOnly: false)
  let proxy = NSObject()
  session.windowLinks[42] = [ObjectIdentifier(proxy)]
  var menu = ControlMessage.WindowStream(windowId: 42, ssrc: 8, codec: .hevc, width: 2, height: 2)
  #expect(session.receive(menu))
  menu.alpha = WindowAlpha.pack([0, 128, 255, 0])
  #expect(!session.receive(menu)) // no keyframe request for a mask update
  #expect(session.stream(for: 42)?.alpha == menu.alpha)
  session.forgetWindow(42)
  #expect(!session.receive(menu))
  #expect(session.stream(for: 42) == nil)
  session.windowLinks[42] = [ObjectIdentifier(proxy)]
  #expect(session.receive(menu))
}
