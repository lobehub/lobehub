import Foundation
import StreamLink
import StreamProtocol

/// A viewer app's side of the helper's viewer link: opens one remote Mac and turns the frames into
/// typed callbacks on `queue`.
public final class ViewerLinkClient: @unchecked Sendable {
  public var onState: ((_ state: String, _ reason: String?) -> Void)?
  public var onControlOpen: (() -> Void)?
  public var onControl: ((ControlMessage) -> Void)?
  public var onVideo: ((ViewerLinkVideo) -> Void)?
  /// An access unit of one window this app opened (open-window).
  public var onWindowVideo: ((UInt32, ViewerLinkVideo) -> Void)?
  public var onAudio: ((_ timestamp: UInt32, _ packet: Data) -> Void)?
  public var onClipboard: ((Data, _ binary: Bool) -> Void)?
  var onRdpAvailable: ((Bool) -> Void)?
  var onRdp: ((Data) -> Void)?
  func sendRdp(_ data: Data) { socket.send(.rdp(data)) }
  /// RDP-UDP datagrams of this window's RDP connection, to and from the stream's rdp-udp track.
  var onRdpUdp: ((Data) -> Void)?
  /// The PC added the rdp-udp track: an RDP connection from now on may offer Windows UDP.
  var onRdpUdpOpen: (() -> Void)?
  func sendRdpUdp(_ data: Data) { socket.send(.rdpUdp(data)) }
  public var onFiles: ((Data, _ binary: Bool) -> Void)?
  public var onLink: ((String) -> Void)?
  /// What the helper found of the Mac's identity: verified, unsigned or changed, and the six digits
  /// both screens show once both ends signed.
  public var onIdentity: ((_ state: String, _ pairingCode: String?) -> Void)?
  /// The stream's round trip, about once a second.
  public var onStats: ((ViewerLinkMessage) -> Void)?
  /// Whether the helper took the system shortcuts for this app, else what is missing.
  public var onSystemKeys: ((Bool, String?) -> Void)?
  /// A Dock swipe the helper took from this Mac while the window is in full screen.
  public var onDockGesture: ((InputMessage.Gesture) -> Void)?
  /// The Mac's login password saved in Vault (nil: none), and whether one sent to be saved was taken.
  public var onVaultPassword: ((String?) -> Void)?
  public var onVaultSaved: ((Bool) -> Void)?
  public func readVault() { socket.send(ViewerLinkMessage(type: "unlock-vault-read").frame()) }
  public func saveToVault(name: String, password: String) {
    socket.send(ViewerLinkMessage(type: "unlock-vault-save", name: name, password: password).frame())
  }
  public var onClose: (() -> Void)?
  /// The home page's list of computers (subscribeHome); nil devices with reason "unavailable" when unread.
  public var onDevices: ((_ devices: [HomeDevice]?, _ signedIn: Bool, _ reason: String?) -> Void)?
  public func subscribeHome() { socket.send(ViewerLinkMessage(type: "home").frame()) }
  /// The home page opens a computer: the helper opens its viewer app (`rdp`: into High Performance).
  public func openViewer(deviceId: String, name: String, rdp: Bool) {
    socket.send(ViewerLinkMessage(type: "open-viewer", deviceId: deviceId, name: name, rdp: rdp ? true : nil).frame())
  }
  /// How a pairing of this device goes (one started here, or any LobeHub runs): connecting, code, paired or failed.
  public var onPairState: ((_ deviceId: String, _ sessionId: String, _ stage: String, _ code: String?, _ reason: String?) -> Void)?
  /// The home page pairs this device with a computer: LobeHub runs it and the helper reports pair-state.
  public func startPair(deviceId: String) { socket.send(ViewerLinkMessage(type: "pair", deviceId: deviceId).frame()) }
  public func cancelPair(sessionId: String) { socket.send(ViewerLinkMessage(type: "pair-cancel", sessionId: sessionId).frame()) }
  /// The stream session the helper last said this app is in; the ended card shows it.
  public private(set) var sessionId: String?

  public let queue: DispatchQueue
  private let socket: FrameSocket

  public init?(socketPath: String, queue: DispatchQueue = DispatchQueue(label: "lobehub.remote.link")) {
    guard let socket = FrameSocket.connect(path: socketPath, queue: queue) else { return nil }
    self.queue = queue
    self.socket = socket
    socket.onFrame = { [weak self] frame in self?.received(frame) }
    socket.onClose = { [weak self] in self?.onClose?() }
    socket.start()
  }

  /// Asks for a keyframe of one window's stream (its picture failed to decode).
  public func requestKeyframe(windowId: Int) {
    socket.send(ViewerLinkMessage(type: "keyframe", windowId: windowId).frame())
  }

  /// Gives a remote window its own app here (the helper makes that app's proxy and opens it there).
  /// `at`: where the window's top left is in this viewer (screen points), for it to start there.
  public func popOut(windowId: Int, bundleId: String, appName: String, macName: String, at: CGPoint? = nil) {
    socket.send(ViewerLinkMessage(type: "pop-out", windowId: windowId, bundleId: bundleId, appName: appName, name: macName,
                                  x: at.map { Double($0.x) }, y: at.map { Double($0.y) }).frame())
  }

  /// `main` false: this app shows windows only and gets no frames of the selected source.
  /// `bundleId`: the remote app this proxy stands for; it gets that app's sound.
  /// `retrust`: trust the Mac's changed identity key again once both screens showed the same digits.
  public func open(deviceId: String, relayOnly: Bool = false, main: Bool = true, bundleId: String? = nil, retrust: Bool = false) {
    socket.send(ViewerLinkMessage(type: "open", deviceId: deviceId, relayOnly: relayOnly ? true : nil, main: main ? nil : false,
                                  bundleId: bundleId, retrust: retrust ? true : nil).frame())
  }

  public func send(_ control: ControlMessage) {
    socket.send(ViewerLinkMessage(type: "control", message: JSONObject(StreamProtocol.encode(control))).frame())
  }

  public func send(_ input: InputMessage) {
    guard let data = try? JSONEncoder().encode(input) else { return }
    socket.send(ViewerLinkMessage(type: "input", message: JSONObject(data)).frame())
  }

  public func requestKeyframe() { socket.send(ViewerLinkMessage(type: "keyframe").frame()) }
  /// The window in front wants (or gives back) the system shortcuts; they arrive as this process's keys.
  /// With `gestures` (in full screen), the Dock's swipes too: they arrive at onDockGesture.
  public func wantSystemKeys(_ want: Bool, gestures: Bool = false) {
    socket.send(ViewerLinkMessage(type: "system-keys", taken: want, pid: want ? ProcessInfo.processInfo.processIdentifier : nil,
                                  gestures: want && gestures ? true : nil).frame())
  }
  /// "Allow" on the notice: the helper has LobeHub guide to `missing`, or restart.
  public func allowSystemKeys(_ missing: String) { socket.send(ViewerLinkMessage(type: "allow-system-keys", missing: missing).frame()) }
  public func sendClipboard(_ data: Data, binary: Bool) { socket.send(.clipboard(binary: binary, data: data)) }
  public func sendFiles(_ data: Data, binary: Bool) { socket.send(.files(binary: binary, data: data)) }
  public func close() { socket.close() }

  private func received(_ frame: ViewerLinkFrame) {
    switch frame {
    case let .message(data):
      guard let message = try? JSONDecoder().decode(ViewerLinkMessage.self, from: data) else { return }
      switch message.type {
      case "rdp-available", "rdp-unavailable": onRdpAvailable?(message.type == "rdp-available")
      case "rdp-udp-open": onRdpUdpOpen?()
      case "state":
        if let id = message.sessionId { sessionId = id }
        onState?(message.state ?? "", message.reason)
      case "control-open": onControlOpen?()
      case "link": if let link = message.link { onLink?(link) }
      case "identity": onIdentity?(message.state ?? "", message.pairingCode)
      case "stats": onStats?(message)
      case "devices": onDevices?(message.devices, message.signedIn ?? true, message.reason)
      case "pair-state":
        if let deviceId = message.deviceId, let sessionId = message.sessionId, let stage = message.state {
          onPairState?(deviceId, sessionId, stage, message.pairingCode, message.reason)
        }
      case "system-keys": onSystemKeys?(message.taken ?? false, message.missing)
      case "unlock-vault": onVaultPassword?(message.password)
      case "unlock-vault-saved": onVaultSaved?(message.saved ?? false)
      case "dock-gesture":
        if let data = message.message?.data, let gesture = try? JSONDecoder().decode(InputMessage.Gesture.self, from: data) {
          onDockGesture?(gesture)
        }
      case "control": if let data = message.message?.data, let control = StreamProtocol.parseControl(data) { onControl?(control) }
      default: break
      }
    case let .rdp(data): onRdp?(data)
    case let .rdpUdp(data): onRdpUdp?(data)
    case let .video(video): onVideo?(video)
    case let .audio(timestamp, packet): onAudio?(timestamp, packet)
    case let .clipboard(binary, data): onClipboard?(data, binary)
    case let .files(binary, data): onFiles?(data, binary)
    case let .windowVideo(windowId, video): onWindowVideo?(windowId, video)
    }
  }
}
