import Foundation

/// One rdp-v1 byte stream. Neither FreeRDP nor other processes can connect to a local
/// listener. The helper forwards these frames only for the link that sent OPEN.
final class RdpPipe: @unchecked Sendable {
  private enum Op: UInt8 { case open = 1, ready, data, ack, close }
  private let id = UInt32.random(in: 1...UInt32.max)
  private let send: (Data) -> Void
  private let io = DispatchQueue(label: "lobehub.rdp.io")
  private let writer = DispatchQueue(label: "lobehub.rdp.write")
  private let source: DispatchSourceRead
  private let socket: Int32
  let client: Int32
  private var closed = false
  private var ready = false
  private var incoming = 0
  private var receivedBytes = 0
  private var outgoing = 0
  private var suspended = false
  private static let window = 32
  private static let chunk = 16384
  var onReady: (() -> Void)?
  var onEnd: ((_ opened: Bool) -> Void)?

  init?(send: @escaping (Data) -> Void) {
    var fds: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else { return nil }
    var yes: Int32 = 1
    for fd in fds {
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes)))
      _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
    }
    client = fds[0]
    socket = fds[1]
    self.send = send
    source = DispatchSource.makeReadSource(fileDescriptor: socket, queue: io)
    source.setEventHandler { [weak self] in self?.readNext() }
    source.setCancelHandler { [socket, writer] in writer.async { Darwin.close(socket) } }
    source.resume()
  }

  deinit {
    if suspended { source.resume() }
    source.cancel()
    Darwin.close(client)
  }

  func open() {
    io.async { self.write(.open) }
    io.asyncAfter(deadline: .now() + 12) { [weak self] in
      guard let self, !ready else { return }
      finish()
    }
  }

  func takeReceivedBytes() -> Int {
    io.sync { defer { receivedBytes = 0 }; return receivedBytes }
  }

  func close() { io.async { self.finish() } }
  func receive(_ data: Data) { io.async { self.handle(data) } }

  private func write(_ op: Op, _ payload: Data = Data()) {
    guard !closed else { return }
    var frame = Data([op.rawValue])
    withUnsafeBytes(of: id.bigEndian) { frame.append(contentsOf: $0) }
    frame.append(payload)
    send(frame)
  }

  private func handle(_ frame: Data) {
    guard !closed, frame.count >= 5,
          frame.withUnsafeBytes({ $0.loadUnaligned(fromByteOffset: 1, as: UInt32.self).bigEndian }) == id else { return }
    switch Op(rawValue: frame.first!) {
    case .ready where !ready && frame.count == 5:
      ready = true
      onReady?()
    case .ack where outgoing > 0 && frame.count == 5:
      outgoing -= 1
      if suspended { suspended = false; source.resume() }
    case .data where ready && incoming < Self.window && (6...Self.chunk + 5).contains(frame.count):
      incoming += 1
      receivedBytes += frame.count - 5
      writer.async {
        let success = frame.withUnsafeBytes { bytes in
          var offset = 5
          while offset < bytes.count {
            let n = Darwin.write(self.socket, bytes.baseAddress! + offset, bytes.count - offset)
            if n < 0 && errno == EINTR { continue }
            guard n > 0 else { return false }
            offset += n
          }
          return true
        }
        self.io.async {
          self.incoming -= 1
          if success { self.write(.ack) } else { self.finish() }
        }
      }
    case .close: finish(notify: false)
    default: finish()
    }
  }

  private func readNext() {
    guard !closed, !suspended else { return }
    var bytes = Data(count: Self.chunk)
    let n = bytes.withUnsafeMutableBytes { recv(socket, $0.baseAddress!, $0.count, MSG_DONTWAIT) }
    if n < 0 && (errno == EAGAIN || errno == EINTR) { return }
    guard ready, n > 0 else { finish(); return }
    outgoing += 1
    if outgoing == Self.window { suspended = true; source.suspend() }
    write(.data, bytes.prefix(n))
  }

  private func finish(notify: Bool = true) {
    guard !closed else { return }
    if notify { write(.close) }
    closed = true
    onReady = nil
    shutdown(socket, SHUT_RDWR)
    if suspended { suspended = false; source.resume() }
    source.cancel()
    onEnd?(ready)
  }
}
