import Darwin
import Foundation
import StreamProtocol

/// A loopback TCP connection to adb's forward tunnel.
final class TunnelSocket: @unchecked Sendable {
  private let fd: Int32
  private var source: DispatchSourceRead?
  private let lock = NSLock()
  private var closed = false

  private init(fd: Int32) { self.fd = fd }

  static func connect(port: UInt16) -> TunnelSocket? {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return nil }
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    let connected = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    guard connected == 0 else { Darwin.close(fd); return nil }
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, socklen_t(MemoryLayout<Int32>.size))
    return TunnelSocket(fd: fd)
  }

  /// One byte within `timeout`: adb accepts a tunnel with no server behind it, then closes it.
  func readFirstByte(timeout: TimeInterval) -> Bool {
    var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
    guard poll(&poller, 1, Int32(timeout * 1000)) == 1 else { return false }
    var byte: UInt8 = 0
    return read(fd, &byte, 1) == 1
  }

  func start(queue: DispatchQueue, onData: @escaping (Data) -> Void, onClose: @escaping () -> Void) {
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    var buffer = [UInt8](repeating: 0, count: 256 * 1024)
    source.setEventHandler { [fd] in
      let count = read(fd, &buffer, buffer.count)
      if count > 0 { onData(Data(buffer[0..<count])) } else { source.cancel(); onClose() }
    }
    lock.withLock { self.source = source }
    source.resume()
  }

  func write(_ data: Data) {
    guard !lock.withLock({ closed }) else { return }
    data.withUnsafeBytes { raw in
      var offset = 0
      while offset < raw.count {
        let sent = Darwin.write(fd, raw.baseAddress! + offset, raw.count - offset)
        if sent <= 0 { return }
        offset += sent
      }
    }
  }

  func close() {
    let source: DispatchSourceRead? = lock.withLock {
      guard !closed else { return nil }
      closed = true
      return self.source
    }
    if let source { source.setCancelHandler { [fd] in Darwin.close(fd) }; source.cancel() } else if !lock.withLock({ self.source != nil }) { Darwin.close(fd) }
  }
}

/// Mirrors and controls one phone with scrcpy's server (android/androidStream.ts): pushes the jar,
/// starts it through a forward tunnel, turns its H.264 into the frames the transport sends; input goes
/// back on the control socket. The encoder keeps its starting bitrate; a keyframe request resets it.
final class AndroidStream: VideoSource, DeviceInput, @unchecked Sendable {
  static let maxSize = 1920, maxFps = 60
  static let devicePath = "/data/local/tmp/lobehub-scrcpy-server.jar"
  /// A keyframe request restarts the phone's encoder; more often than this only adds stalls.
  static let minResetInterval: TimeInterval = 1

  struct Frame { var data: Data; var key: Bool; var paramSets: [Data]; var width: Int; var height: Int; var captureUs: Int64 }
  struct Failure: Error, CustomStringConvertible { var description: String }

  private let adb: String, serial: String
  private let queue = DispatchQueue(label: "lobehub.stream.android")
  private let server = Process()
  private var video: TunnelSocket!
  private var control: TunnelSocket!
  private var port = 0
  private let lock = NSLock()
  private var closed = false
  private var connected = false
  private var log = ""
  private var size = (width: 0, height: 0)
  private var paramSets: [Data] = []
  private var input = AndroidControl()
  private var lastReset = Date.distantPast

  init(adb: String, serial: String, serverJar: URL, bitRate: Int,
       onFrame: @escaping (Frame) -> Void, onStopped: @escaping @Sendable (String) -> Void) throws {
    self.adb = adb
    self.serial = serial
    let scid = String(format: "%08x", UInt32.random(in: 0..<0x7fff_ffff))
    _ = try Adb.run(adb, serial: serial, ["push", serverJar.path, Self.devicePath], timeout: 60)
    port = Int(try Adb.run(adb, serial: serial, ["forward", "tcp:0", "localabstract:scrcpy_\(scid)"]).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
    guard port > 0 else { throw Failure(description: "adb could not open a tunnel to the phone.") }

    server.executableURL = URL(fileURLWithPath: adb)
    server.arguments = ["-s", serial, "shell", "CLASSPATH=\(Self.devicePath)", "app_process", "/", "com.genymobile.scrcpy.Server"]
      + Scrcpy.serverArguments(bitRate: bitRate, codec: .h264, maxFps: Self.maxFps, maxSize: Self.maxSize, scid: scid)
    let output = Pipe()
    server.standardOutput = output
    server.standardError = output
    server.standardInput = FileHandle.nullDevice
    output.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let text = String(decoding: handle.availableData, as: UTF8.self)
      self?.lock.withLock { self?.log = String(((self?.log ?? "") + text).suffix(2000)) }
    }
    server.terminationHandler = { [weak self] process in
      guard let self else { return }
      let last = self.lock.withLock { self.log }.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n").last.map(String.init) ?? ""
      let message = "The phone's streaming helper stopped (\(process.terminationStatus)). \(last)".trimmingCharacters(in: .whitespaces)
      let (wasConnected, wasClosed) = self.lock.withLock { (self.connected, self.closed) }
      if wasConnected, !wasClosed {
        onStopped(message)
        self.close()
      }
    }
    do {
      try server.run()
      video = try connectFirst()
      guard let control = TunnelSocket.connect(port: UInt16(port)) else { throw Failure(description: "The phone did not open its control channel.") }
      self.control = control
      lock.withLock { connected = true }
    } catch {
      close()
      throw error
    }
    // The server writes clipboard and acknowledgement messages back; none is used yet.
    control.start(queue: queue, onData: { _ in }, onClose: { [weak self] in self?.close() })
    let demuxer = Scrcpy.Demuxer(dummyByte: false)
    let stop: @Sendable (String) -> Void = { [weak self] message in
      guard let self, !self.lock.withLock({ self.closed }) else { return }
      onStopped(message)
      self.close()
    }
    video.start(queue: queue, onData: { [weak self] chunk in
      guard let self else { return }
      do {
        for event in try demuxer.push(chunk) { self.handle(event, onFrame: onFrame, stop: stop) }
      } catch {
        stop("\(error)")
      }
    }, onClose: { stop("The phone disconnected.") })
  }

  /// The forward tunnel accepts before the server listens: retried until its first byte arrives.
  private func connectFirst() throws -> TunnelSocket {
    for _ in 0..<100 {
      if !server.isRunning {
        throw Failure(description: "The phone's streaming helper stopped. \(lock.withLock { log }.split(separator: "\n").last ?? "")")
      }
      if let socket = TunnelSocket.connect(port: UInt16(port)) {
        if socket.readFirstByte(timeout: 1) { return socket }
        socket.close()
      }
      usleep(100_000)
    }
    throw Failure(description: "The phone did not start the streaming helper.")
  }

  private func handle(_ event: Scrcpy.Event, onFrame: (Frame) -> Void, stop: (String) -> Void) {
    switch event {
    case let .disabled(error):
      stop(error ? "The phone could not encode its screen." : "The phone turned its video stream off.")
    case let .session(width, height):
      lock.withLock { size = (width, height) }
    case let .packet(config, key, _, data):
      let current = lock.withLock { size }
      guard current.width > 0 else { return }
      let nals = Scrcpy.splitAnnexB(data)
      let sets = nals.filter { Scrcpy.isParameterSet(.h264, $0) }
      if config { paramSets = sets; return }
      if !sets.isEmpty { paramSets = sets }
      let media = nals.filter { !Scrcpy.isParameterSet(.h264, $0) }
      guard !media.isEmpty else { return }
      onFrame(Frame(data: Scrcpy.avcc(media), key: key, paramSets: key ? paramSets : [], width: current.width, height: current.height,
                    captureUs: Int64(DispatchTime.now().uptimeNanoseconds / 1000)))
    case .codec:
      break
    }
  }

  // MARK: VideoSource

  func requestKeyframe() {
    let now = Date()
    guard lock.withLock({ () -> Bool in
      guard now.timeIntervalSince(lastReset) >= Self.minResetInterval else { return false }
      lastReset = now
      return true
    }) else { return }
    control?.write(Scrcpy.resetVideo)
  }

  /// The phone's encoder keeps the bitrate it started with.
  func setBitrate(_ bitsPerSecond: Int) {}

  // MARK: DeviceInput

  func apply(_ message: InputMessage) {
    let (width, height) = lock.withLock { size }
    for bytes in lock.withLock({ input.messages(for: message, width: width, height: height) }) { control?.write(bytes) }
  }

  func hinge(_ degrees: Double) {}

  func setClipboard(_ text: String, paste: Bool) { control?.write(lock.withLock { input.clipboard(text, paste: paste) }) }

  func close() {
    let first = lock.withLock { () -> Bool in
      guard !closed else { return false }
      closed = true
      return true
    }
    guard first else { return }
    video?.close()
    control?.close()
    if server.isRunning { server.terminate() }
    if port > 0 { _ = try? Adb.run(adb, serial: serial, ["forward", "--remove", "tcp:\(port)"], timeout: 5) }
  }
}

/// A phone's clipboard through scrcpy's control socket: text goes onto it; reading it back needs
/// scrcpy's device messages, which are not handled yet.
struct AndroidClipboard: ClipboardBackend {
  let stream: AndroidStream
  func read() throws -> ClipboardContent? { throw Run.Failure(description: "Copying from the phone's clipboard is not supported yet.") }
  func write(_ content: ClipboardContent) throws {
    guard content.mime == .text else { throw Run.Failure(description: "A phone takes text only.") }
    stream.setClipboard(String(decoding: content.bytes, as: UTF8.self), paste: false)
  }
}
