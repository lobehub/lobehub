import AppKit
import CRdp
import CryptoKit
import OSLog
import StreamProtocol
import StreamPublisher

struct RdpLogin {
  let account: String
  let password: String
  /// Always shared, as This PC › LobeHub: where dropped files go.
  let drive: URL?
  /// The folder the person chose to share too, as This PC › Transfer.
  let folder: URL?
  let clipboard: Bool
  /// RDP-UDP when the PC opens the track (RdpUdpPreference).
  var udp: Bool
  var layout: RdpLayout

  var credentials: (domain: String, user: String) {
    let parts = account.split(separator: "\\", maxSplits: 1, omittingEmptySubsequences: false)
    return (parts.count == 2 ? String(parts[0]) : "", String(parts.last ?? ""))
  }
}

/// FreeRDP owns negotiation, graphics, input, Display Control, CLIPRDR and the redirected drives.
/// Serialize its event loop and input on one queue. The pipe stays live during blocking NLA.
final class RdpClient: @unchecked Sendable {
  let pipe: RdpPipe
  /// RDP-UDP's path, when the connection may offer it (RdpUdpSetting.offers).
  let datagrams: RdpDatagramPipe?
  private let worker = DispatchQueue(label: "lobehub.rdp.client", qos: .userInitiated)
  private var context: OpaquePointer?
  /// The Remote Desktop session's screen in pixels, as the last picture had it (main thread).
  private(set) var size = CGSize.zero
  private let frames = NSLock()
  private var latest: CGImage?
  /// Asks (on the main thread) whether to trust the PC's certificate; FreeRDP waits for the answer.
  var verify: ((String, @escaping (Bool) -> Void) -> Void)?
  var onFrame: ((CGImage) -> Void)?
  var onText: ((String) -> Void)?
  /// Windows copied files: their packed list (RdpFileList), on the main thread.
  var onFiles: ((Data) -> Void)?
  /// Display Control came up (the area Windows takes in all) or went away (nil).
  var onDisplay: ((UInt64?) -> Void)?
  /// Windows signed the user in to the desktop, not just showed its sign-in screen.
  var onSignedIn: (() -> Void)?
  var onEnd: ((Bool) -> Void)?
  /// RDP-UDP's tunnel became ready (true) or stopped carrying (false), on the main thread.
  var onUdp: ((Bool) -> Void)?
  private var udpReady = false
  private let failureLock = NSLock()
  private var failureCode: UInt32 = 0
  private var udpEnded = false
  /// The connection ended because its RDP-UDP tunnel broke down (RdpUdpSetting.reconnectsOverTcp).
  var endedByUdp: Bool { failureLock.withLock { udpEnded } }
  /// FreeRDP's error for a connection that failed or ended (0: none known, as when the tunnel went).
  var failure: UInt32 { failureLock.withLock { failureCode } }

  private func noteFailure(_ ctx: OpaquePointer) {
    if lh_rdp_ended_by_udp(ctx) {
      failureLock.withLock { udpEnded = true }
      RdpClient.log.notice("rdp: the UDP tunnel broke down and ended the connection")
    }
    let code = lh_rdp_error(ctx)
    guard code != 0 else { return }
    failureLock.withLock { if failureCode == 0 { failureCode = code } }
    RdpClient.log.error("rdp: \(String(cString: lh_rdp_error_name(code)), privacy: .public) (0x\(String(code, radix: 16), privacy: .public))")
  }
  static let log = Logger(subsystem: "com.lobehub.remote", category: "rdp")
  private var hostName = ""
  /// The name Windows shows this Mac by ("LobeHub on <name>"), once connecting.
  var clientName: String { failureLock.withLock { hostName } }

  init?(send: @escaping (Data) -> Void, sendDatagram: ((Data) -> Void)? = nil) {
    guard let pipe = RdpPipe(send: send) else { return nil }
    self.pipe = pipe
    datagrams = sendDatagram.flatMap { RdpDatagramPipe(send: $0) }
    pipe.onEnd = { [weak self] opened in
      guard let self else { return }
      self.worker.async { self.disconnect() }
      DispatchQueue.main.async { self.onEnd?(opened) }
    }
  }

  func start(_ login: RdpLogin) {
    pipe.onReady = { [weak self] in
      guard let self else { return }
      self.pipe.onReady = nil
      self.worker.async { self.connect(login) }
    }
    pipe.open()
  }

  func stop() {
    // Give FreeRDP a chance to send its disconnect before closing the socket. If NLA
    // is still blocking the worker, closing the socket also interrupts negotiation.
    worker.async {
      self.disconnect()
      self.pipe.close()
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { [pipe] in pipe.close() }
  }

  private func disconnect() {
    if let datagrams {
      datagrams.close()
      RdpClient.log.notice("\(datagrams.summary, privacy: .public)")
    }
    guard let ctx = context else { return }
    context = nil
    lh_rdp_free(ctx)
    Unmanaged.passUnretained(self).release()
  }

  private static func owner(_ user: UnsafeMutableRawPointer?) -> RdpClient {
    Unmanaged<RdpClient>.fromOpaque(user!).takeUnretainedValue()
  }

  static func fingerprint(_ pem: Data) -> String? {
    guard let encoded = String(data: pem, encoding: .utf8)?.components(separatedBy: "-----BEGIN CERTIFICATE-----").dropFirst().first,
          let body = encoded.components(separatedBy: "-----END CERTIFICATE-----").first,
          let der = Data(base64Encoded: body, options: .ignoreUnknownCharacters),
          SecCertificateCreateWithData(nil, der as CFData) != nil else { return nil }
    return SHA256.hash(data: der).map { String(format: "%02X", $0) }.joined(separator: ":")
  }

  private func connect(_ login: RdpLogin) {
    var callbacks = lh_rdp_callbacks()
    callbacks.user = Unmanaged.passRetained(self).toOpaque()
    callbacks.verify = { user, pem, length in
      guard let pem, let fingerprint = RdpClient.fingerprint(Data(bytes: pem, count: length)) else { return false }
      let client = RdpClient.owner(user)
      // The question is a sheet: the main thread goes on while FreeRDP's waits for its answer.
      let answer = RdpAnswer()
      DispatchQueue.main.async {
        guard let verify = client.verify else { answer.give(false); return }
        verify(fingerprint) { answer.give($0) }
      }
      return answer.wait()
    }
    callbacks.signed_in = { user in
      let client = RdpClient.owner(user)
      DispatchQueue.main.async { client.onSignedIn?() }
    }
    callbacks.paint = { user, pixels, width, height, stride in
      guard let pixels else { return }
      RdpClient.owner(user).paint(pixels, Int(width), Int(height), Int(stride))
    }
    callbacks.display = { user, ready, area in
      let client = RdpClient.owner(user)
      DispatchQueue.main.async { client.onDisplay?(ready ? area : nil) }
    }
    callbacks.files = { user, list, length in
      guard let list else { return }
      let data = Data(bytes: list, count: length)
      let client = RdpClient.owner(user)
      DispatchQueue.main.async { client.onFiles?(data) }
    }
    callbacks.text = { user, bytes, count in
      guard let bytes, let value = String(data: Data(bytes: bytes, count: count), encoding: .utf16LittleEndian) else { return }
      let client = RdpClient.owner(user)
      DispatchQueue.main.async {
        client.onText?(value.trimmingCharacters(in: CharacterSet(charactersIn: "\0")).replacingOccurrences(of: "\r\n", with: "\n"))
      }
    }
    guard let ctx = lh_rdp_new(pipe.client, callbacks) else {
      Unmanaged.passUnretained(self).release()
      stop()
      return
    }
    context = ctx
    let name = String(cString: lh_rdp_client_name(ctx))
    failureLock.withLock { hostName = name }
    let (domain, user) = login.credentials
    let layout = lh_rdp_layout(width: login.layout.width, height: login.layout.height,
                               desktop_scale: login.layout.desktopScale, device_scale: login.layout.deviceScale)
    let connected = lh_rdp_connect(ctx, domain, user, login.password, layout, login.clipboard,
                                   login.drive?.path ?? "", login.folder?.path ?? "", datagrams?.takeClient() ?? -1)
    guard connected else { noteFailure(ctx); stop(); return }
    tick()
  }

  private func tick() {
    guard let context else { return }
    guard lh_rdp_tick(context) else { noteFailure(context); stop(); return }
    if datagrams != nil {
      let ready = lh_rdp_udp_ready(context)
      if ready != udpReady {
        udpReady = ready
        RdpClient.log.notice("rdp: UDP tunnel \(ready ? "ready, graphics go over RDP-UDP" : "no longer carrying", privacy: .public)")
        DispatchQueue.main.async { self.onUdp?(ready) }
      }
    }
    worker.async { self.tick() }
  }

  // Keep only the latest complete frame while AppKit is busy.
  private func paint(_ pixels: UnsafePointer<UInt8>, _ width: Int, _ height: Int, _ stride: Int) {
    guard (1...8192).contains(width), (1...8192).contains(height), stride >= width * 4, stride <= 65536,
          let provider = CGDataProvider(data: Data(bytes: pixels, count: stride * height) as CFData),
          let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                              bytesPerRow: stride, space: CGColorSpaceCreateDeviceRGB(),
                              bitmapInfo: [.byteOrder32Little, CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue)],
                              provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return }
    let schedule = frames.withLock { defer { latest = image }; return latest == nil }
    if schedule {
      DispatchQueue.main.async {
        if let frame = self.frames.withLock({ defer { self.latest = nil }; return self.latest }) {
          self.size = CGSize(width: frame.width, height: frame.height)
          self.onFrame?(frame)
        }
      }
    }
  }

  /// What was copied here, for Windows to paste: text, and files as a text/uri-list.
  func offer(text value: String?, files: String?) {
    worker.async {
      guard let ctx = self.context else { return }
      let normalized = value?.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\n", with: "\r\n")
      let data = normalized?.data(using: .utf16LittleEndian) ?? Data()
      data.withUnsafeBytes { lh_rdp_offer(ctx, $0.bindMemory(to: UInt8.self).baseAddress, $0.count, files ?? "") }
    }
  }

  /// Puts the files Windows copied last on this Mac's pasteboard; `then` runs on the main thread
  /// right after, before anything else there can see the pasteboard change.
  func pasteFiles(then: @escaping (Bool) -> Void) {
    worker.async {
      guard let ctx = self.context else { DispatchQueue.main.async { then(false) }; return }
      // On the main thread, as the pasteboard wants, while this queue (which frees the context) waits.
      DispatchQueue.main.sync { then(lh_rdp_paste_files(ctx)) }
    }
  }

  /// Asks Windows for this size and scale; false (on the main thread) while Display Control is not up.
  func resize(_ layout: RdpLayout, then: ((Bool) -> Void)? = nil) {
    worker.async {
      guard let ctx = self.context else { return }
      let sent = lh_rdp_resize(ctx, lh_rdp_layout(width: layout.width, height: layout.height,
                                                  desktop_scale: layout.desktopScale, device_scale: layout.deviceScale))
      if let then { DispatchQueue.main.async { then(sent) } }
    }
  }

  struct Pixel: Equatable {
    let x: UInt16
    let y: UInt16
  }

  /// The pixel of a screen of `size` under x, y (0..1) of its picture, as pointer input and drops
  /// both send it; nil before there is a picture.
  static func pixel(_ x: Double, _ y: Double, in size: CGSize) -> Pixel? {
    guard size.width >= 1, size.height >= 1 else { return nil }
    return Pixel(x: UInt16(min(1, max(0, x)) * (size.width - 1)), y: UInt16(min(1, max(0, y)) * (size.height - 1)))
  }

  func input(_ message: InputMessage) {
    let size = size
    guard size.width > 0 else { return }
    worker.async {
      guard let ctx = self.context else { return }
      func mouse(_ flags: UInt16, _ x: Double, _ y: Double) {
        guard let at = Self.pixel(x, y, in: size) else { return }
        lh_rdp_mouse(ctx, flags, at.x, at.y)
      }
      switch message {
      case let .mouseMove(m): mouse(0x0800, m.x, m.y)
      case let .mouse(m):
        let button: UInt16 = m.button == .left ? 0x1000 : m.button == .right ? 0x2000 : 0x4000
        mouse(button | (m.phase == .down ? 0x8000 : 0), m.x, m.y)
      case let .wheel(w):
        for (axis, delta) in [(UInt16(0x0200), -w.dy), (UInt16(0x0400), w.dx)] where delta != 0 {
          let ticks = Int(min(255, max(1, abs(delta) * 3)))
          mouse(axis | UInt16(delta < 0 ? 512 - ticks : ticks), w.x, w.y)
        }
      case let .key(key):
        // Command is Control for native Mac copy and paste. Right Command is the Windows key.
        let code = key.code == "MetaLeft" ? "ControlLeft" : key.code == "MetaRight" ? "MetaLeft" : key.code
        if let mac = KeyCodes.mac[code] { lh_rdp_key(ctx, mac, key.phase == .down) }
      default: break
      }
    }
  }
}
