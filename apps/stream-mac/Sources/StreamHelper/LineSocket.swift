import Darwin
import Foundation

public enum HelperError: Error, Equatable {
  /// Another helper already serves this app's socket.
  case alreadyRunning
  case socket(String, Int32)
}

/// One accepted connection: newline-delimited JSON lines in both directions.
final class LineLink: @unchecked Sendable {
  private let fd: Int32
  private let queue: DispatchQueue
  private var source: DispatchSourceRead?
  private var buffer = Data()
  private var closed = false
  var onLine: ((Data) -> Void)?
  var onClose: (() -> Void)?

  init(fd: Int32, queue: DispatchQueue) {
    self.fd = fd
    self.queue = queue
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
  }

  func start() {
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    source.setEventHandler { [weak self] in self?.readAvailable() }
    source.setCancelHandler { [fd] in Darwin.close(fd) }
    self.source = source
    source.resume()
  }

  private func readAvailable() {
    var chunk = [UInt8](repeating: 0, count: 65536)
    let n = read(fd, &chunk, chunk.count)
    guard n > 0 else { close(); return }
    buffer.append(contentsOf: chunk[0..<n])
    while let newline = buffer.firstIndex(of: 0x0A) {
      let line = buffer[buffer.startIndex..<newline]
      buffer.removeSubrange(buffer.startIndex...newline)
      if line.count > HelperProtocol.maxLineBytes { close(); return }
      if !line.isEmpty { onLine?(Data(line)) }
      if closed { return }
    }
    // What is left is one unfinished line.
    if buffer.count > HelperProtocol.maxLineBytes { close() }
  }

  func send(_ data: Data) {
    guard !closed else { return }
    var line = data
    line.append(0x0A)
    line.withUnsafeBytes { raw in
      var offset = 0
      while offset < raw.count {
        let n = write(fd, raw.baseAddress! + offset, raw.count - offset)
        if n <= 0 { return }
        offset += n
      }
    }
  }

  func close() {
    guard !closed else { return }
    closed = true
    source?.cancel()
    onClose?()
  }
}

/// Listens on a unix socket path. A socket file left by a helper that died is removed; one a live
/// helper still answers on refuses to start, so two helpers never serve one app.
final class LineServer: @unchecked Sendable {
  private let fd: Int32
  private let path: String
  private var source: DispatchSourceRead?

  /// `admit` decides on each accepted connection before it becomes a link.
  init(path: String, queue: DispatchQueue, admit: @escaping (Int32) -> Bool = { _ in true },
       onLink: @escaping (LineLink) -> Void) throws {
    self.path = path
    try FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    var fd = try Self.bind(path)
    if fd == -EADDRINUSE {
      if Self.answers(path) { throw HelperError.alreadyRunning }
      unlink(path)
      fd = try Self.bind(path)
    }
    guard fd >= 0 else { throw HelperError.socket("bind", -fd) }
    guard listen(fd, 8) == 0 else { Darwin.close(fd); throw HelperError.socket("listen", errno) }
    self.fd = fd
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    source.setEventHandler {
      let client = accept(fd, nil, nil)
      guard client >= 0 else { return }
      guard admit(client) else { Darwin.close(client); return }
      onLink(LineLink(fd: client, queue: queue))
    }
    source.setCancelHandler { Darwin.close(fd) }
    self.source = source
    source.resume()
  }

  func close() {
    source?.cancel()
    source = nil
    unlink(path)
  }

  private static func address(_ path: String) -> sockaddr_un {
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    _ = withUnsafeMutableBytes(of: &addr.sun_path) { raw in path.utf8CString.withUnsafeBytes { raw.copyMemory(from: $0) } }
    return addr
  }

  /// The bound socket, or -errno.
  private static func bind(_ path: String) throws -> Int32 {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw HelperError.socket("socket", errno) }
    var addr = address(path)
    let rc = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    if rc == 0 { return fd }
    let error = errno
    Darwin.close(fd)
    return -error
  }

  private static func answers(_ path: String) -> Bool {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    defer { Darwin.close(fd) }
    var addr = address(path)
    return withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    } == 0
  }
}
