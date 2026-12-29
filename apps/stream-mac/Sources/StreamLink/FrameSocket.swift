import Foundation

/// One end of a viewer link: reads frames off a connected unix socket on `queue`, writes them in
/// order. Closing (either side) reports once through `onClose`.
public final class FrameSocket: @unchecked Sendable {
  public var onFrame: ((ViewerLinkFrame) -> Void)?
  public var onClose: (() -> Void)?

  private let fd: Int32
  private let queue: DispatchQueue
  private let writeQueue: DispatchQueue
  private var source: DispatchSourceRead?
  private var buffer = Data()
  private var closed = false
  private let lock = NSLock()

  public init(fd: Int32, queue: DispatchQueue) {
    self.fd = fd
    self.queue = queue
    writeQueue = DispatchQueue(label: "lobehub.stream.link.write")
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
  }

  /// Connects to the helper's viewer socket at `path`.
  public static func connect(path: String, queue: DispatchQueue) -> FrameSocket? {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0, path.utf8.count < 104 else { if fd >= 0 { Darwin.close(fd) }; return nil }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    _ = withUnsafeMutableBytes(of: &addr.sun_path) { raw in path.utf8CString.withUnsafeBytes { raw.copyMemory(from: $0) } }
    let rc = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    guard rc == 0 else { Darwin.close(fd); return nil }
    return FrameSocket(fd: fd, queue: queue)
  }

  public func start() {
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    source.setEventHandler { [weak self] in self?.readAvailable() }
    source.setCancelHandler { [fd] in Darwin.close(fd) }
    self.source = source
    source.resume()
  }

  public func send(_ frame: ViewerLinkFrame) {
    let data = frame.encoded()
    writeQueue.async { [weak self] in
      guard let self, !self.isClosed else { return }
      var offset = 0
      while offset < data.count {
        let n = data.withUnsafeBytes { Darwin.write(self.fd, $0.baseAddress! + offset, data.count - offset) }
        if n > 0 { offset += n; continue }
        if n < 0 && (errno == EINTR || errno == EAGAIN) { continue }
        self.queue.async { self.close() }
        return
      }
    }
  }

  public var isClosed: Bool { lock.withLock { closed } }

  public func close() {
    let first = lock.withLock { () -> Bool in defer { closed = true }; return !closed }
    guard first else { return }
    if let source { source.cancel() } else { Darwin.close(fd) }
    source = nil
    onClose?()
  }

  private func readAvailable() {
    var chunk = [UInt8](repeating: 0, count: 256 * 1024)
    let n = read(fd, &chunk, chunk.count)
    guard n > 0 else { close(); return }
    buffer.append(contentsOf: chunk[0..<n])
    do {
      while let frame = try ViewerLinkFrame.take(from: &buffer) { onFrame?(frame) }
    } catch {
      close()
    }
  }
}

/// Listens on a unix socket for viewer apps; `admit` vets each connection before it becomes a link.
public final class FrameServer: @unchecked Sendable {
  private let fd: Int32
  private let path: String
  private var source: DispatchSourceRead?

  public init(path: String, queue: DispatchQueue, admit: @escaping (Int32) -> Bool, onLink: @escaping (FrameSocket) -> Void) throws {
    self.path = path
    try FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    unlink(path)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0, path.utf8.count < 104 else { if fd >= 0 { Darwin.close(fd) }; throw ViewerLinkError.badFrame }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    _ = withUnsafeMutableBytes(of: &addr.sun_path) { raw in path.utf8CString.withUnsafeBytes { raw.copyMemory(from: $0) } }
    let bound = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    guard bound == 0, listen(fd, 16) == 0 else { Darwin.close(fd); throw ViewerLinkError.badFrame }
    chmod(path, 0o600)
    self.fd = fd
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    source.setEventHandler {
      let client = accept(fd, nil, nil)
      guard client >= 0 else { return }
      guard admit(client) else { Darwin.close(client); return }
      onLink(FrameSocket(fd: client, queue: queue))
    }
    source.setCancelHandler { Darwin.close(fd) }
    self.source = source
    source.resume()
  }

  public func close() {
    source?.cancel()
    source = nil
    unlink(path)
  }
}
