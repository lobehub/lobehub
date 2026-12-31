import Foundation

/// Whether RDP goes over RDP-UDP for one PC: the sign-in sheet's weak-network box, kept per PC and
/// ticked until the person unticks it. Unticked, the connection stays on TCP.
struct RdpUdpPreference {
  private let defaults: UserDefaults
  private let key: String

  init(defaults: UserDefaults = .standard, deviceId: String) {
    self.defaults = defaults
    key = "lobehub.streaming.rdp-udp.\(deviceId)"
  }

  func read() -> Bool { defaults.object(forKey: key) as? Bool ?? true }

  func write(_ on: Bool) { defaults.set(on, forKey: key) }
}

enum RdpUdpSetting {
  /// FreeRDP gets a datagram path only when the person wants it and the PC opened the track.
  static func offers(allowed: Bool, trackOpen: Bool) -> Bool { allowed && trackOpen }
}

/// RDP-UDP datagrams between FreeRDP and the helper's rdp-udp track: one end of a datagram
/// socketpair goes to FreeRDP (`takeClient`, once), the other is read here and relayed. Nothing
/// listens on the network; a datagram is passed on whole or not at all.
final class RdpDatagramPipe: @unchecked Sendable {
  static let maxDatagram = 1400
  private let socket: Int32
  private var client: Int32
  private let source: DispatchSourceRead
  private let io = DispatchQueue(label: "lobehub.rdp.udp")
  private let send: (Data) -> Void
  private let lock = NSLock()
  private var fromPc = 0
  private var toPc = 0
  private var dropped = 0
  private var receivedBytes = 0
  private var closed = false

  init?(send: @escaping (Data) -> Void) {
    var fds: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_DGRAM, 0, &fds) == 0 else { return nil }
    var yes: Int32 = 1
    // Room for a burst of a frame's datagrams either way.
    var size: Int32 = 1 << 20
    for fd in fds {
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes)))
      setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &size, socklen_t(MemoryLayout.size(ofValue: size)))
      setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &size, socklen_t(MemoryLayout.size(ofValue: size)))
      _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
    }
    client = fds[0]
    socket = fds[1]
    _ = fcntl(socket, F_SETFL, fcntl(socket, F_GETFL) | O_NONBLOCK)
    self.send = send
    source = DispatchSource.makeReadSource(fileDescriptor: socket, queue: io)
    source.setEventHandler { [weak self] in self?.readAll() }
    source.setCancelHandler { [socket] in Darwin.close(socket) }
    source.resume()
  }

  deinit {
    close()
    if client >= 0 { Darwin.close(client) }
  }

  /// FreeRDP's end, which it owns from now on (lh_rdp_connect); -1 after the first call.
  func takeClient() -> Int32 {
    lock.withLock {
      defer { client = -1 }
      return client
    }
  }

  /// Datagrams each way, and those dropped (over-size, or no room on the way to FreeRDP).
  var counts: (fromPc: Int, toPc: Int, dropped: Int) { lock.withLock { (fromPc, toPc, dropped) } }
  var summary: String {
    let c = counts
    return "rdp-udp: \(c.fromPc) from the PC, \(c.toPc) to the PC, \(c.dropped) dropped"
  }

  /// One datagram from the PC, for FreeRDP; dropped when FreeRDP has no room, as on a network.
  func receive(_ data: Data) {
    guard (1...Self.maxDatagram).contains(data.count) else {
      lock.withLock { dropped += 1 }
      return
    }
    io.async { [self] in
      guard !lock.withLock({ closed }) else { return }
      let sent = data.withUnsafeBytes { Darwin.send(socket, $0.baseAddress, $0.count, 0) }
      lock.withLock {
        if sent == data.count {
          fromPc += 1
          receivedBytes += sent
        } else {
          dropped += 1
        }
      }
    }
  }

  /// Bytes from the PC handed to FreeRDP since the last call: the stats' bitrate once RDP-UDP
  /// carries the graphics (the TCP pipe then carries next to nothing).
  func takeReceivedBytes() -> Int { lock.withLock { defer { receivedBytes = 0 }; return receivedBytes } }

  func close() {
    let wasOpen = lock.withLock { defer { closed = true }; return !closed }
    if wasOpen { source.cancel() }
  }

  private func readAll() {
    var buffer = [UInt8](repeating: 0, count: Self.maxDatagram + 1)
    while !lock.withLock({ closed }) {
      let n = buffer.withUnsafeMutableBytes { recv(socket, $0.baseAddress, $0.count, MSG_DONTWAIT) }
      if n < 0 && errno == EINTR { continue }
      guard n > 0 else { return }
      // More than the track carries: not a datagram RDP-UDP sends (its MTU here is 1160).
      guard n <= Self.maxDatagram else {
        lock.withLock { dropped += 1 }
        continue
      }
      lock.withLock { toPc += 1 }
      send(Data(buffer[0..<n]))
    }
  }
}
