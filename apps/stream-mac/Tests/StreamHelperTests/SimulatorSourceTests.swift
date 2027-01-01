import Darwin
import Foundation
import StreamLink
import StreamPublisher
import StreamProtocol
import Testing
@testable import StreamHelper

/// The first booted Simulator of this Mac, if any: picked to watch only, never to touch.
private func bootedSimulator() -> SimulatorEntry? { (try? Simulators.list())?.first { $0.state == .booted } }

@Test(.enabled(if: bootedSimulator() != nil, "needs a booted Simulator"))
func aViewerSeesABootedSimulatorWithItsBody() async throws {
  let simulator = try #require(bootedSimulator())
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  // The person at this Mac allows nothing: a Simulator needs no desktop consent.
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: false, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "sim.viewer")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()
  defer { app.close() }
  func controls() -> [ControlMessage] {
    received.messages.compactMap { message in
      guard message.type == "control", let data = message.message?.data else { return nil }
      return StreamProtocol.parseControl(data)
    }
  }
  app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true}}"#.utf8))).frame())
  // The sources list it.
  try await eventually(10) {
    controls().contains { if case let .sources(s) = $0 { s.simulators.contains { $0.udid == simulator.udid } } else { false } }
  }
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"select","source":{"kind":"simulator","udid":"\#(simulator.udid)"}}"#.utf8))).frame())
  // Its picture, at its own size, and its body.
  try await eventually(15) { received.keyframes > 0 }
  #expect(controls().contains { if case let .selected(s) = $0 { s.source == .simulator(udid: simulator.udid) && s.width > 0 } else { false } })
  try await eventually(10) {
    controls().contains { if case let .deviceBody(b) = $0 { b.udid == simulator.udid && b.body.screen.width > 0 } else { false } }
  }
  // No consent was asked, so none was refused.
  #expect(!controls().contains { if case let .error(e) = $0 { e.code == "consent_denied" } else { false } })
}

/// Asks about Simulators apart from the desktop, before looking for the one selected: no Simulator
/// needs to run. `allow`: what the person at this Mac answers; nil asks no one.
private func selectSimulator(allow: Bool?) async throws -> (asked: [String], controls: [ControlMessage]) {
  final class Asked: @unchecked Sendable {
    private let lock = NSLock()
    private var names: [String] = []
    func add(_ name: String) { lock.withLock { names.append(name) } }
    var all: [String] { lock.withLock { names } }
  }
  let asked = Asked()
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: false, credential: nil) }
  if let allow {
    sessions.requestSimulatorConsent = { _, viewerName, _, showCode in
      asked.add(viewerName)
      // The person here compares the digits: the viewer shows its own.
      showCode()
      return allow
    }
  }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "sim.consent")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()
  defer { app.close() }
  func controls() -> [ControlMessage] {
    received.messages.compactMap { message in
      guard message.type == "control", let data = message.message?.data else { return nil }
      return StreamProtocol.parseControl(data)
    }
  }
  app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true}}"#.utf8))).frame())
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"select","source":{"kind":"simulator","udid":"00000000-0000-0000-0000-000000000000"}}"#.utf8))).frame())
  try await eventually(10) { controls().contains { if case .error = $0 { true } else { false } } }
  return (asked.all, controls())
}

@Test func asksThePersonHereBeforeShowingASimulatorAndStopsAtNo() async throws {
  let (asked, controls) = try await selectSimulator(allow: false)
  #expect(asked == ["Studio"])
  #expect(controls.contains { if case let .consent(c) = $0 { c.state == .pending } else { false } })
  #expect(controls.contains { if case let .consent(c) = $0 { c.state == .confirmCode } else { false } })
  #expect(controls.contains { if case let .consent(c) = $0 { c.state == .denied } else { false } })
  #expect(controls.contains { if case let .error(e) = $0 { e.code == "consent_denied" } else { false } })
}

@Test func looksForTheSimulatorOnceThePersonHereAllowsIt() async throws {
  let (asked, controls) = try await selectSimulator(allow: true)
  #expect(asked == ["Studio"])
  #expect(controls.contains { if case let .error(e) = $0 { e.code == "source_unavailable" } else { false } })
}

/// Both set the process's ADB variable: one at a time.
@Suite(.serialized) struct FakeAdbTests {
  @Test func aViewerThatStreamsPhonesGetsAdbsPhonesInItsSources() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lh-adb-\(UUID().uuidString.prefix(6))")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let adb = dir.appendingPathComponent("adb")
    try "#!/bin/sh\necho 'List of devices attached'\necho '1A2B3C4D device usb:1-2 model:Pixel_8_Pro transport_id:1'\n"
      .write(to: adb, atomically: true, encoding: .utf8)
    chmod(adb.path, 0o755)
    setenv("ADB", adb.path, 1)
    defer { unsetenv("ADB") }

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
    let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "phone.viewer")))
    let received = Received()
    app.onFrame = { received.add($0) }
    app.start()
    defer { app.close() }
    app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
    try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
    app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true},"android":true}"#.utf8))).frame())
    try await eventually(10) {
      received.messages.contains { message in
        guard message.type == "control", let data = message.message?.data, case let .sources(s)? = StreamProtocol.parseControl(data) else { return false }
        return s.android == [AndroidEntry(model: "Pixel 8 Pro", serial: "1A2B3C4D", state: .device)]
      }
    }
  }

  @Test func aPhoneThatFailsToStartLeavesTheDesktopsPictureRunning() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lh-adb-\(UUID().uuidString.prefix(6))")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    // A phone is listed, but pushing scrcpy's server to it fails.
    let adb = dir.appendingPathComponent("adb")
    try """
    #!/bin/sh
    case "$*" in
      *devices*) echo 'List of devices attached'; echo '1A2B3C4D device usb:1-2 model:Pixel_8 transport_id:1' ;;
      *) echo "adb: error: failed" >&2; exit 1 ;;
    esac
    """.write(to: adb, atomically: true, encoding: .utf8)
    chmod(adb.path, 0o755)
    setenv("ADB", adb.path, 1)
    defer { unsetenv("ADB") }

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
    let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "phone.fail.viewer")))
    let received = Received()
    app.onFrame = { received.add($0) }
    app.start()
    defer { app.close() }
    func control(_ json: String) { app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(json.utf8))).frame()) }
    app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
    try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
    control(#"{"type":"hello","protocol":1,"viewerName":"Studio","decoders":{"h264":true,"hevc":true},"android":true}"#)
    control(#"{"type":"select","source":{"kind":"display"}}"#)
    try await eventually(15) { received.keyframes > 0 }
    control(#"{"type":"select","source":{"kind":"android","serial":"1A2B3C4D"}}"#)
    try await eventually(15) {
      received.messages.contains { message in
        guard message.type == "control", let data = message.message?.data, case let .error(e)? = StreamProtocol.parseControl(data) else { return false }
        return e.code == "source_unavailable"
      }
    }
    // The desktop is still what is shown, and its picture still comes.
    let before = received.keyframes
    app.send(ViewerLinkMessage(type: "keyframe").frame())
    try await eventually(5) { received.keyframes > before }
  }
}
