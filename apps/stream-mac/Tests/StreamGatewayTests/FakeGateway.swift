import Foundation
import Network

/// A WebSocket server on localhost standing in for Device Gateway: records what each connection
/// sends and lets a test answer, ack or close it.
final class FakeGateway: @unchecked Sendable {
  final class Connection: @unchecked Sendable {
    let nw: NWConnection
    private let lock = NSLock()
    private var _received: [[String: Any]] = []
    init(_ nw: NWConnection) { self.nw = nw }
    var received: [[String: Any]] { lock.withLock { _received } }
    func record(_ object: [String: Any]) { lock.withLock { _received.append(object) } }

    func send(_ json: String) {
      let meta = NWProtocolWebSocket.Metadata(opcode: .text)
      let context = NWConnection.ContentContext(identifier: "text", metadata: [meta])
      nw.send(content: Data(json.utf8), contentContext: context, isComplete: true, completion: .contentProcessed { _ in })
    }

    func close(reason: String) {
      let meta = NWProtocolWebSocket.Metadata(opcode: .close)
      meta.closeCode = .protocolCode(.normalClosure)
      let context = NWConnection.ContentContext(identifier: "close", metadata: [meta])
      nw.send(content: Data(reason.utf8), contentContext: context, isComplete: true, completion: .contentProcessed { [nw] _ in nw.cancel() })
    }
  }

  private let listener: NWListener
  private let queue = DispatchQueue(label: "fake-gateway")
  private let lock = NSLock()
  private var _connections: [Connection] = []
  /// Answer `auth` with `auth_success` and `heartbeat` with `heartbeat_ack` unless turned off.
  var autoAuth = true
  var autoHeartbeatAck = true

  init() throws {
    let params = NWParameters.tcp
    let options = NWProtocolWebSocket.Options()
    options.autoReplyPing = true
    params.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
    listener = try NWListener(using: params, on: .any)
    listener.newConnectionHandler = { [weak self] nw in self?.accept(nw) }
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
    listener.start(queue: queue)
    _ = ready.wait(timeout: .now() + 5)
  }

  var url: String { "http://127.0.0.1:\(listener.port!.rawValue)" }
  var connections: [Connection] { lock.withLock { _connections } }

  private func accept(_ nw: NWConnection) {
    let connection = Connection(nw)
    lock.withLock { _connections.append(connection) }
    nw.start(queue: queue)
    receive(connection)
  }

  private func receive(_ connection: Connection) {
    connection.nw.receiveMessage { [weak self] data, _, _, error in
      guard let self, error == nil else { return }
      if let data, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        connection.record(object)
        switch object["type"] as? String {
        case "auth" where autoAuth: connection.send(#"{"type":"auth_success"}"#)
        case "heartbeat" where autoHeartbeatAck: connection.send(#"{"type":"heartbeat_ack"}"#)
        default: break
        }
      }
      receive(connection)
    }
  }

  func stop() { listener.cancel(); connections.forEach { $0.nw.cancel() } }
}

func eventually(_ seconds: Double = 5, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(10))
  }
}
