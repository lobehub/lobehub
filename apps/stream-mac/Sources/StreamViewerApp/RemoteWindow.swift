import AppKit
import StreamLink
import StreamProtocol

/// One remote Mac in a window: opens it through the helper, says hello, streams its desktop, and
/// shows the connection state over the picture until frames arrive.
public final class RemoteWindow: NSObject, NSWindowDelegate {
  public let window: NSWindow
  public let view: RemoteView
  private let status = NSTextField(labelWithString: "")
  private let link: ViewerLinkClient
  private let deviceId: String
  private let relayOnly: Bool
  private var framesShown = 0
  public private(set) var state = "opening"
  public var onEnded: ((String?) -> Void)?

  public init(link: ViewerLinkClient, deviceId: String, name: String, relayOnly: Bool) {
    self.link = link
    self.deviceId = deviceId
    self.relayOnly = relayOnly
    view = RemoteView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800))
    window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
    window.title = name
    window.contentView = view
    window.delegate = self
    window.contentAspectRatio = NSSize(width: 16, height: 10)
    window.center()
    status.textColor = .white
    status.font = .systemFont(ofSize: 15, weight: .medium)
    status.alignment = .center
    status.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(status)
    NSLayoutConstraint.activate([
      status.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      status.centerYAnchor.constraint(equalTo: view.centerYAnchor),
    ])
    view.onInput = { [link] in link.send($0) }
    view.onNeedKeyframe = { [link] in link.requestKeyframe() }
    wire()
  }

  public func start() {
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(view)
    setStatus(String(localized: "Connecting…"))
    link.open(deviceId: deviceId, relayOnly: relayOnly)
  }

  private func wire() {
    link.onState = { [weak self] state, reason in DispatchQueue.main.async { self?.stateChanged(state, reason) } }
    link.onControlOpen = { [weak self] in DispatchQueue.main.async { self?.hello() } }
    link.onControl = { [weak self] control in DispatchQueue.main.async { self?.control(control) } }
    link.onVideo = { [weak self] unit in
      DispatchQueue.main.async {
        guard let self else { return }
        self.view.show(unit)
        self.framesShown += 1
        if self.framesShown == 1 { self.setStatus(nil) }
      }
    }
    link.onClose = { [weak self] in DispatchQueue.main.async { self?.stateChanged("ended", "helper_gone") } }
  }

  private func hello() {
    let size = window.contentView?.bounds.size ?? .zero
    let scale = window.backingScaleFactor
    let json: [String: Any] = [
      "type": "hello", "protocol": 1, "viewerName": Host.current().localizedName ?? "Mac",
      "decoders": ["h264": true, "hevc": true],
      "viewport": ["width": Int(size.width * scale), "height": Int(size.height * scale)],
    ]
    if let data = try? JSONSerialization.data(withJSONObject: json), let message = StreamProtocol.parseControl(data) { link.send(message) }
  }

  private func control(_ message: ControlMessage) {
    switch message {
    case .sources:
      if let data = try? JSONSerialization.data(withJSONObject: ["type": "select", "source": ["kind": "display"]]),
         let select = StreamProtocol.parseControl(data) { link.send(select) }
    case let .selected(selected):
      if selected.width > 0, selected.height > 0 {
        window.contentAspectRatio = NSSize(width: selected.width, height: selected.height)
      }
    case let .consent(consent):
      if consent.state == .pending { setStatus(String(localized: "Waiting for the person at the other Mac to allow it…")) }
      if consent.state == .denied { setStatus(String(localized: "The other Mac did not allow it.")) }
    case let .error(error): setStatus(error.message)
    default: break
    }
  }

  private func stateChanged(_ next: String, _ reason: String?) {
    state = next
    switch next {
    case "connecting": if framesShown == 0 { setStatus(String(localized: "Connecting…")) }
    case "ended":
      setStatus(Self.describe(reason))
      onEnded?(reason)
    default: break
    }
  }

  static func describe(_ reason: String?) -> String {
    switch reason {
    case "busy": String(localized: "Someone else is viewing that Mac.")
    case "target_offline": String(localized: "That Mac is offline.")
    case "connect_timeout", "connection_failed": String(localized: "Could not connect to that Mac.")
    case "connection_lost": String(localized: "The connection was lost.")
    case "peer_closed": String(localized: "The other Mac ended the session.")
    case "peer_local_network_denied": String(localized: "macOS keeps LobeHub off the local network on the other Mac.")
    default: String(localized: "The session ended.")
    }
  }

  private func setStatus(_ text: String?) {
    status.stringValue = text ?? ""
    status.isHidden = text == nil
  }

  public func windowDidResignKey(_ notification: Notification) { view.releaseModifiers() }

  public func windowWillClose(_ notification: Notification) { link.close() }
}
