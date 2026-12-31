import StreamLink
import StreamGateway
import Foundation
@testable import StreamHelper

/// Plays LobeHub's main process on the helper's unix socket.
final class AppClient: @unchecked Sendable {
  let fd: Int32
  private let lock = NSLock()
  private var buffer = Data()
  private var lines: [[String: Any]] = []
  private(set) var closed = false

  init?(path: String) {
    fd = socket(AF_UNIX, SOCK_STREAM, 0)
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    _ = withUnsafeMutableBytes(of: &addr.sun_path) { raw in path.utf8CString.withUnsafeBytes { raw.copyMemory(from: $0) } }
    let rc = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    if rc != 0 { Darwin.close(fd); return nil }
    Thread.detachNewThread { [self] in
      var chunk = [UInt8](repeating: 0, count: 65536)
      while true {
        let n = read(fd, &chunk, chunk.count)
        if n <= 0 { lock.withLock { closed = true }; return }
        lock.withLock {
          buffer.append(contentsOf: chunk[0..<n])
          while let newline = buffer.firstIndex(of: 0x0A) {
            let line = buffer[buffer.startIndex..<newline]
            buffer.removeSubrange(buffer.startIndex...newline)
            if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] { lines.append(object) }
          }
        }
      }
    }
  }

  var received: [[String: Any]] { lock.withLock { lines } }
  var isClosed: Bool { lock.withLock { closed } }
  func received(_ type: String) -> [[String: Any]] { received.filter { $0["type"] as? String == type } }

  func send(_ json: String) { write(Data((json + "\n").utf8)) }
  func write(_ data: Data) { data.withUnsafeBytes { _ = Darwin.write(fd, $0.baseAddress, data.count) } }
  func close() { Darwin.close(fd) }
}

final class FakeGatewayConnector: GatewayConnector, @unchecked Sendable {
  private let lock = NSLock()
  private var _calls: [String] = []
  var onReady: (@Sendable (Bool) -> Void)?
  var calls: [String] { lock.withLock { _calls } }
  func connect(_ config: HelperGatewayConfig) { lock.withLock { _calls.append("connect:\(config.deviceId):\(config.token)") } }
  func updateToken(_ token: String) { lock.withLock { _calls.append("token:\(token)") } }
  func disconnect() { lock.withLock { _calls.append("disconnect") } }
}

final class FakeSessions: SessionHost, @unchecked Sendable {
  private let lock = NSLock()
  private var _ended: [String] = []
  private var _live: [PublishingSession] = []
  var onChange: (@Sendable () -> Void)?
  var publishing: [PublishingSession] { lock.withLock { _live } }
  var ended: [String] { lock.withLock { _ended } }
  func endAll(reason: String) { lock.withLock { _ended.append("all:\(reason)"); _live = [] }; onChange?() }
  func end(sessionId: String) { lock.withLock { _ended.append(sessionId); _live.removeAll { $0.id == sessionId } }; onChange?() }
  func setLive(_ sessions: [PublishingSession]) { lock.withLock { _live = sessions }; onChange?() }
}

final class ExitRecorder: @unchecked Sendable {
  private let lock = NSLock()
  private var codes: [Int32] = []
  func record(_ code: Int32) { lock.withLock { codes.append(code) } }
  var exited: [Int32] { lock.withLock { codes } }
}

func eventually(_ seconds: Double = 5, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(10))
  }
}

func socketPath() -> String { NSTemporaryDirectory() + "lh-\(UUID().uuidString.prefix(8)).sock" }

/// Plays Device Gateway between a viewing helper ("studio") and a publishing one ("air") in one process.
final class FakeRelay: @unchecked Sendable {
  var viewers: HelperViewers!
  var sessions: HelperSessions!
  /// Makes the viewer a guest with this access, as the gateway stamps one.
  var guestAccess: String?
  /// Loses what either end says when it ends, as the gateway does once the session's record is gone.
  var losesEndings = false
  private let lock = NSLock()
  private var _kinds: [String] = []
  var kinds: [String] { lock.withLock { _kinds } }

  private func delivery(_ signal: StreamSignal, from: String, ice: Bool = false) -> StreamSignalDelivery {
    var object: [String: Any] = ["kind": signal.kind, "sessionId": signal.sessionId, "fromDeviceId": from]
    if let payload = signal.payload, let data = try? JSONEncoder().encode(payload) { object["payload"] = try? JSONSerialization.jsonObject(with: data) }
    if ice { object["iceServers"] = [[String: Any]]() }
    if signal.kind == "open", let guestAccess {
      object["guest"] = ["userId": "u2", "name": "Mia", "grantId": "g1", "access": guestAccess,
                         "expiresAt": (Date().timeIntervalSince1970 + 300) * 1000] as [String: Any]
    }
    let data = try! JSONSerialization.data(withJSONObject: object)
    return try! JSONDecoder().decode(StreamSignalDelivery.self, from: data)
  }

  func fromViewer(_ signal: StreamSignal) {
    lock.withLock { _kinds.append("v:\(signal.kind)") }
    if losesEndings && ["close", "reject"].contains(signal.kind) { return }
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
    if losesEndings && ["close", "reject"].contains(signal.kind) { return }
    viewers.handle(delivery(signal, from: "air"))
  }
}

final class Received: @unchecked Sendable {
  final class Lines: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []
    func add(_ line: String) { lock.withLock { lines.append(line) } }
    var all: [String] { lock.withLock { lines } }
  }

  private let lock = NSLock()
  private var frames: [ViewerLinkFrame] = []
  func add(_ frame: ViewerLinkFrame) { lock.withLock { frames.append(frame) } }
  var all: [ViewerLinkFrame] { lock.withLock { frames } }
  var messages: [ViewerLinkMessage] {
    all.compactMap { if case let .message(data) = $0 { try? JSONDecoder().decode(ViewerLinkMessage.self, from: data) } else { nil } }
  }
  var keyframes: Int { all.filter { if case let .video(v) = $0 { v.key } else { false } }.count }
}

