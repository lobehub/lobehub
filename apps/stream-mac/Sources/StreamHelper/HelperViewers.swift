import Foundation
import StreamGateway
import StreamLink
import StreamProtocol
import StreamPublisher
import StreamViewer

/// The helper's viewing side: a viewer app asks over its local link to open a remote Mac; the helper
/// opens the session through its own Device Gateway connection, answers the publisher's offer, and
/// forwards what arrives (frames, sound, control, clipboard, files) to every link attached to that
/// Mac, and their control and input back. One session per remote Mac, as sessions/sessionManager.ts
/// runs the viewer role: it ends when the peer closes or rejects, never connects, stays disconnected,
/// or when the last viewer app lets go.
public final class HelperViewers: @unchecked Sendable {
  public typealias Timing = HelperSessions.Timing

  private typealias Session = HelperViewerSession

  public var log: (@Sendable (String) -> Void)?

  /// A window to give its own app on this Mac: what the helper needs to make that app's proxy.
  public struct PopOut: Sendable {
    public var deviceId: String
    public var macName: String
    public var bundleId: String
    public var appName: String
    public var windowId: Int
    /// The app's icon (PNG), when the remote Mac sent it in time.
    public var icon: Data?
    /// Where the window's top left was in the viewer (screen points, y up).
    public var at: CGPoint?
  }

  /// What LobeHub Remote's home pages subscribe to ("home"); nil serves none.
  public var home: HomeFeed?
  /// The Vault a viewer reads and saves its Mac's login password in; nil answers none.
  public var vault: UnlockVault?
  /// A home page asked to open a computer ("open-viewer"); `rdp`: straight into High Performance.
  public var onOpenViewer: (@Sendable (_ deviceId: String, _ name: String, _ rdp: Bool) -> Void)?
  /// A home page asked to pair this device with a computer ("pair"), or cancelled its pairing ("pair-cancel").
  public var onPairStart: (@Sendable (_ deviceId: String) -> Void)?
  public var onPairCancel: (@Sendable (_ sessionId: String) -> Void)?
  /// Called on the viewers' queue once the icon arrived or the wait ended.
  public var onPopOut: (@Sendable (PopOut) -> Void)?
  /// How long a pop-out waits for the remote app's icon.
  public var iconWait: TimeInterval = 2
  private var iconWaits: [String: [(PopOut) -> Void]] = [:]
  /// macOS refused this helper's traffic on the local network while a session could only connect
  /// there: LobeHub guides the person here to Local Network in System Settings.
  public var onLocalNetworkDenied: (@Sendable () -> Void)?
  /// Keeps ICE on one local address (tests use 127.0.0.1); nil uses every interface.
  public var bindAddress: String?
  /// A viewer's "Allow" for the system shortcuts: `inputMonitoring`, `accessibility` or `restart`.
  public var onAllowSystemKeys: (@Sendable (String) -> Void)?
  /// The system shortcuts for the viewer window in front; touched on `queue` only.
  public var systemKeys = SystemKeys(tap: ChildKeyTap(executable: Bundle.main.executableURL!)) {
    didSet { wireSystemKeys() }
  }

  /// Signs this Mac's answers and keeps the publishers' keys; nil views unsigned, as before identities.
  public weak var identity: (any StreamIdentityAuthority)?

  public let queue = DispatchQueue(label: "lobehub.stream.helper.viewers")
  private let send: @Sendable (StreamSignal) -> Void
  private let timing: Timing
  private var sessions: [String: Session] = [:]
  private var linkSession: [ObjectIdentifier: String] = [:]
  /// Every attached link until it closes: nothing else holds them.
  private var links: [ObjectIdentifier: FrameSocket] = [:]
  private let idsLock = NSLock()
  private var ids: Set<String> = []

  public init(send: @escaping @Sendable (StreamSignal) -> Void, timing: Timing = .standard) {
    self.send = send; self.timing = timing
    systemKeys = SystemKeys(tap: ChildKeyTap(executable: Bundle.main.executableURL!, queue: queue), after: { [queue] delay, work in
      queue.asyncAfter(deadline: .now() + delay, execute: work)
    })
    // didSet does not run for an assignment in the initializer.
    wireSystemKeys()
  }

  /// A window still waiting hears when the permission arrives.
  private func wireSystemKeys() {
    systemKeys.onChange = { [weak self] owner, answer in
      guard let self, let key = owner as? ObjectIdentifier, let link = self.links[key] else { return }
      switch answer {
      case .taken: link.send(ViewerLinkMessage(type: "system-keys", taken: true).frame())
      case let .refused(missing): link.send(ViewerLinkMessage(type: "system-keys", taken: false, missing: missing).frame())
      }
    }
    systemKeys.onGesture = { [weak self] owner, gesture in
      guard let self, let key = owner as? ObjectIdentifier, let link = self.links[key] else { return }
      guard let data = try? JSONEncoder().encode(gesture) else { return }
      link.send(ViewerLinkMessage(type: "dock-gesture", message: JSONObject(data)).frame())
    }
  }

  /// A line libjuice logged. Local Network privacy refuses LAN sends with EHOSTUNREACH (65); ICE
  /// would keep checking until the connect timeout and then only say it could not connect.
  public func libraryLogged(_ line: String) {
    guard line.contains("Send failed, errno=65") else { return }
    queue.async { self.localNetworkRefused() }
  }

  /// Whether `sessionId` is one of this helper's viewing sessions (else it is a publishing one).
  public func owns(_ sessionId: String) -> Bool { idsLock.withLock { ids.contains(sessionId) } }

  public func attach(_ link: FrameSocket) {
    queue.async {
      let key = ObjectIdentifier(link)
      self.links[key] = link
      link.onFrame = { [weak self, weak link] frame in
        guard let self, let link else { return }
        self.queue.async { self.received(frame, from: link) }
      }
      link.onClose = { [weak self] in self?.queue.async { self?.detach(key) } }
      link.start()
    }
  }

  public func handle(_ delivery: StreamSignalDelivery) { queue.async { self.onSignal(delivery) } }

  public func endAll(reason: String) {
    queue.sync { for session in Array(sessions.values) { finish(session, reason: reason, notifyPeer: true) } }
  }

  // MARK: - On `queue`

  private func received(_ frame: ViewerLinkFrame, from link: FrameSocket) {
    let key = ObjectIdentifier(link)
    switch frame {
    case let .message(data):
      guard let message = try? JSONDecoder().decode(ViewerLinkMessage.self, from: data) else { return }
      if message.type == "system-keys" {
        systemKeysAsked(message, from: link)
        return
      }
      if message.type == "home" {
        home?.subscribe(key) { [weak link] message in link?.send(message.frame()) }
        return
      }
      if message.type == "open-viewer", let deviceId = message.deviceId {
        onOpenViewer?(deviceId, message.name ?? deviceId, message.rdp ?? false)
        return
      }
      if message.type == "pair", let deviceId = message.deviceId, !deviceId.isEmpty {
        onPairStart?(deviceId)
        return
      }
      if message.type == "pair-cancel", let sessionId = message.sessionId {
        onPairCancel?(sessionId)
        return
      }
      if message.type == "allow-system-keys" {
        if let missing = message.missing { onAllowSystemKeys?(missing) }
        return
      }
      if message.type == "open", let deviceId = message.deviceId {
        open(deviceId, relayOnly: message.relayOnly ?? false, main: message.main ?? true, retrust: message.retrust ?? false, link: link)
        if let bundleId = message.bundleId, let session = linkSession[key].flatMap({ sessions[$0] }) { session.linkBundles[key] = bundleId }
        return
      }
      guard let session = linkSession[key].flatMap({ sessions[$0] }), let viewer = session.viewer else { return }
      switch message.type {
      case "control":
        if let data = message.message?.data, var control = StreamProtocol.parseControl(data) {
          if routeWindow(control, from: key, in: session, viewer: viewer) { return }
          // A Mac that allowed this device from now on lets it in on the credential it issued, once
          // it proved it holds the key pinned for it; one trusted again is asked with the digits.
          if case var .hello(hello) = control {
            if hello.unattendedCredential == nil, session.identity.trusted, let kept = credential?(session.peer) {
              hello.unattendedCredential = kept
            }
            if session.retrust { hello.confirmCode = true }
            control = .hello(hello)
          }
          viewer.sendControl(control)
        }
      case "input":
        if let data = message.message?.data, let input = try? JSONDecoder().decode(InputMessage.self, from: data) { viewer.sendInput(input) }
      case "keyframe":
        if let windowId = message.windowId.map(UInt32.init) {
          if let stream = session.stream(for: windowId) { viewer.requestKeyframe(ssrc: UInt32(stream.ssrc)) }
        } else {
          viewer.requestKeyframe()
        }
      case "pop-out":
        guard let windowId = message.windowId, let bundleId = message.bundleId else { return }
        let at = message.x.flatMap { x in message.y.map { CGPoint(x: x, y: $0) } }
        popOut(PopOut(deviceId: session.peer, macName: message.name ?? session.peer, bundleId: bundleId,
                      appName: message.appName ?? bundleId, windowId: windowId, at: at), viewer: viewer)
      // Only the Mac this link views: a viewer never reads another Mac's password.
      case "unlock-vault-read":
        let peer = session.peer
        guard let vault else { return link.send(ViewerLinkMessage(type: "unlock-vault", deviceId: peer).frame()) }
        vault.read(deviceId: peer) { [weak link] password in
          link?.send(ViewerLinkMessage(type: "unlock-vault", deviceId: peer, password: password).frame())
        }
      case "unlock-vault-save":
        let peer = session.peer
        guard let password = message.password, !password.isEmpty else { return }
        guard let vault else { return link.send(ViewerLinkMessage(type: "unlock-vault-saved", deviceId: peer, saved: false).frame()) }
        vault.save(deviceId: peer, name: message.name ?? peer, password: password) { [weak link] saved in
          link?.send(ViewerLinkMessage(type: "unlock-vault-saved", deviceId: peer, saved: saved).frame())
        }
      case "close": finish(session, reason: "viewer_closed", notifyPeer: true)
      default: break
      }
    case let .rdp(data):
      guard let session = linkSession[key].flatMap({ sessions[$0] }), session.mainLinks.contains(key),
            let viewer = session.viewer, viewer.rdpOpen else { return }
      let id = Data(data.dropFirst().prefix(4))
      if data.first == 1, data.count == 5 {
        guard session.rdpOwner == nil else {
          link.send(.rdp(Data([5]) + id))
          return
        }
        session.rdpOwner = (key, id)
      }
      guard let owner = session.rdpOwner, owner.key == key, owner.id == id else { return }
      viewer.sendRdp(data)
      if data.first == 5 { session.rdpOwner = nil }
    case let .clipboard(binary, data):
      linkSession[key].flatMap { sessions[$0] }?.viewer?.sendClipboard(data, binary: binary)
    case let .files(binary, data):
      guard let session = linkSession[key].flatMap({ sessions[$0] }) else { return }
      deliver(session.files.fromLink(key, (binary, data)), in: session)
    case let .rdpUdp(data):
      // Only the window whose RDP connection this is, and only while it has one.
      guard let session = linkSession[key].flatMap({ sessions[$0] }), session.mainLinks.contains(key),
            let owner = session.rdpOwner, owner.key == key, let viewer = session.viewer else { return }
      viewer.sendRdpUdp(data)
    case .video, .audio, .windowVideo: break
    }
  }

  /// Opening and closing windows is per link: the publisher streams a window while any link has it
  /// open, and a link joining a window already streamed gets a keyframe instead. True when handled.
  private let showingLock = NSLock()
  private var showingCount = 0
  /// Whether another Mac is shown (a session is open).
  public var isShowing: Bool { showingLock.withLock { showingCount > 0 } }
  /// A session opened or ended.
  public var onShowingChanged: (@Sendable () -> Void)?

  private func showingChanged() {
    showingLock.withLock { showingCount = sessions.count }
    onShowingChanged?()
  }

  /// The credential a Mac issued this device for unattended access, which the app keeps.
  public var credential: ((String) -> String?)?
  /// A Mac issued one (the person there allowed this device from now on): the app keeps it.
  public var onCredential: ((String, String) -> Void)?

  private func routeWindow(_ control: ControlMessage, from key: ObjectIdentifier, in session: Session, viewer: ViewerSession) -> Bool {
    switch control {
    case .listWindows:
      session.windowsAskers.append((key, nil))
      return false
    case let .launchApp(app):
      session.windowsAskers.append((key, app.bundleId))
      return false
    case let .openWindow(ref):
      let windowId = UInt32(ref.windowId)
      let already = !(session.windowLinks[windowId]?.isEmpty ?? true)
      session.windowLinks[windowId, default: []].insert(key)
      if already {
        if let stream = session.stream(for: windowId) {
          let message = JSONObject(StreamProtocol.encode(ControlMessage.windowStream(stream)))
          session.links[key]?.send(ViewerLinkMessage(type: "control", message: message).frame())
          viewer.requestKeyframe(ssrc: UInt32(stream.ssrc))
        }
        return true
      }
      return false
    case let .closeWindow(ref):
      let windowId = UInt32(ref.windowId)
      session.windowLinks[windowId]?.remove(key)
      if session.windowLinks[windowId]?.isEmpty == false { return true }
      session.forgetWindow(windowId)
      return false
    default: return false
    }
  }

  private func open(_ deviceId: String, relayOnly: Bool, main: Bool, retrust: Bool, link: FrameSocket) {
    let key = ObjectIdentifier(link)
    if let existing = sessions.values.first(where: { $0.peer == deviceId }) {
      existing.links[key] = link
      if main { existing.mainLinks.insert(key) }
      linkSession[key] = existing.id
      link.send(ViewerLinkMessage(type: "state", state: existing.state, sessionId: existing.id).frame())
      if main && existing.viewer?.rdpOpen == true { link.send(ViewerLinkMessage(type: "rdp-available").frame()) }
      if main && existing.viewer?.rdpUdpOpen == true { link.send(ViewerLinkMessage(type: "rdp-udp-open").frame()) }
      // A viewer app joining a running session needs a keyframe to start decoding.
      if main { existing.viewer?.requestKeyframe() }
      if existing.viewer?.controlOpen == true { link.send(ViewerLinkMessage(type: "control-open").frame()) }
      if let frame = identityFrame(existing) { link.send(frame) }
      return
    }
    let session = Session(id: UUID().uuidString.lowercased(), peer: deviceId, relayOnly: relayOnly)
    session.retrust = retrust
    session.identity = SessionIdentityGate(sessionId: session.id, peer: deviceId, role: .viewer, authority: identity,
                                           queue: queue, send: send)
    session.identity.onSigned = { [weak self, weak session] in
      guard let self, let session, let frame = self.identityFrame(session) else { return }
      for link in session.links.values { link.send(frame) }
    }
    session.links[key] = link
    if main { session.mainLinks.insert(key) }
    linkSession[key] = session.id
    sessions[session.id] = session
    showingChanged()
    idsLock.withLock { _ = ids.insert(session.id) }
    let id = session.id
    let timeout = DispatchWorkItem { [weak self] in
      guard let self, let current = sessions[id] else { return }
      finish(current, reason: "connect_timeout", notifyPeer: true)
    }
    session.connectTimer = timeout
    queue.asyncAfter(deadline: .now() + timing.connectTimeout, execute: timeout)
    log?("stream viewer \(id): opening \(deviceId)\(relayOnly ? ", relay only" : "")")
    broadcast(session, state: "opening")
    send(StreamSignal(kind: "open", sessionId: id, targetDeviceId: deviceId))
  }

  private func onSignal(_ message: StreamSignalDelivery) {
    guard let session = sessions[message.sessionId], session.peer == message.fromDeviceId else { return }
    switch message.kind {
    case "ice_servers":
      guard session.viewer == nil else { return }
      start(session, message)
    case "offer", "answer", "candidate":
      if let viewer = session.viewer { apply(message, to: viewer, in: session) } else { session.pending.append(message) }
    case "close": finish(session, reason: "peer_closed", notifyPeer: false)
    case "reject" where message.rejectReason == "publisher_app_away":
      // The Mac's LobeHub is restarting and nobody there signs: open again within the connect deadline.
      let id = session.id, peer = session.peer
      queue.asyncAfter(deadline: .now() + 2) { [weak self] in
        guard let self, self.sessions[id] != nil else { return }
        self.send(StreamSignal(kind: "open", sessionId: id, targetDeviceId: peer))
      }
    case "reject": finish(session, reason: message.rejectReason ?? "rejected", notifyPeer: false)
    default: break
    }
  }

  private func start(_ session: Session, _ message: StreamSignalDelivery) {
    // TURN over TLS and UDP behind loopback tunnels; libjuice cannot speak TLS itself.
    let relays = TurnRelays.prepare(message.iceServers ?? [])
    session.relays = relays
    var servers = relays.servers
    if session.relayOnly { servers = servers.filter { $0.kind != .stun } }
    guard let viewer = ViewerSession(iceServers: servers, bindAddress: bindAddress) else {
      finish(session, reason: "viewer_failed", notifyPeer: true)
      return
    }
    session.viewer = viewer
    let relayOnly = session.relayOnly
    log?("stream viewer \(session.id): \(servers.count) ICE server(s)\(message.relayUnavailable == true ? ", no relay" : "")")
    let id = session.id, peer = session.peer
    let interfaces = StreamInterfaces()
    // Relay only: neither end learns a direct address of the other, so the two can meet only via TURN.
    let gate = session.identity!
    viewer.onLocalDescription = { [queue] sdp, type in
      let sdp = relayOnly ? RelayOnly.strip(sdp: sdp) : interfaces.preferEthernet(sdp: sdp)
      queue.async { gate.sendDescription(sdp: sdp, type: type) }
    }
    viewer.onLocalCandidate = { [queue] candidate, mid in
      if relayOnly, !RelayOnly.allows(candidate: candidate) { return }
      let candidate = interfaces.preferEthernet(candidate: candidate)
      let signal = StreamSignal(kind: "candidate", payload: .object(["candidate": .string(candidate), "mid": .string(mid)]), sessionId: id, targetDeviceId: peer)
      queue.async { gate.sendCandidate(signal) }
    }
    viewer.onState = { [weak self] state in self?.queue.async { self?.stateChanged(id, state) } }
    viewer.onAccessUnit = { [weak self] received in
      let video = ViewerLinkVideo(codec: received.codec == .h264 ? .h264 : .h265, key: received.unit.key,
                                  timestamp: received.unit.timestamp, nalUnits: received.unit.nalUnits)
      self?.queue.async { self?.forwardMain(id, .video(video)) }
    }
    // The selected source's sound goes to the apps showing it; an app's sound to that app's proxy.
    viewer.onAudio = { [weak self] data, timestamp in self?.queue.async { self?.forwardMain(id, .audio(timestamp: timestamp, packet: data)) } }
    viewer.onAppAudio = { [weak self] ssrc, data, timestamp in
      self?.queue.async {
        guard let self, let session = self.sessions[id], let bundle = session.audioBundles[ssrc] else { return }
        for (key, link) in session.links where session.linkBundles[key] == bundle { link.send(.audio(timestamp: timestamp, packet: data)) }
      }
    }
    viewer.onControl = { [weak self] control in
      let frame = ViewerLinkMessage(type: "control", message: JSONObject(StreamProtocol.encode(control))).frame()
      self?.queue.async {
        guard let self else { return }
        // Kept by the app, never shown to the viewer apps.
        if case let .unattendedCredential(issued) = control {
          if let session = self.sessions[id], session.identity.trusted { self.onCredential?(session.peer, issued.credential) }
          return
        }
        // Opened to trust a Mac's changed key again, and the person there allowed it right after
        // comparing the digits (confirm-code, then granted): that key is kept from now on. A grant
        // without the comparison (a Simulator) trusts nothing.
        if case let .consent(consent) = control, let session = self.sessions[id] {
          let compared = session.codeCompared
          session.codeCompared = consent.state == .confirmCode
          if consent.state == .granted, compared, session.retrust, let key = session.identity.trustAgain() {
            self.identity?.trustAgain(peer: session.peer, key: key)
            if let frame = self.identityFrame(session) { for link in session.links.values { link.send(frame) } }
          }
        }
        self.windowControl(id, control)
        // Keep the mask on the same links as the video. Late metadata after
        // window-closed has no subscribers and cannot recreate the route.
        if case let .windowStream(stream) = control, let session = self.sessions[id] {
          for key in session.windowLinks[UInt32(stream.windowId)] ?? [] { session.links[key]?.send(frame) }
          return
        }
        // A window list goes to the app that asked for it.
        if case let .windows(list) = control, let session = self.sessions[id] {
          if let asker = session.takeAsker(for: list.launchBundleId) { session.links[asker]?.send(frame) }
          return
        }
        self.forward(id, frame)
      }
    }
    viewer.onStreamUnit = { [weak self] ssrc, received in
      let video = ViewerLinkVideo(codec: received.codec == .h264 ? .h264 : .h265, key: received.unit.key,
                                  timestamp: received.unit.timestamp, nalUnits: received.unit.nalUnits)
      self?.queue.async { self?.forwardWindow(id, ssrc: ssrc, video) }
    }
    viewer.onControlOpen = { [weak self] in self?.queue.async { self?.forward(id, ViewerLinkMessage(type: "control-open").frame()) } }
    viewer.onRtt = { [weak self, weak viewer] rtt in
      guard let viewer else { return }
      let pair = viewer.selectedPair
      let rx = viewer.takeReception()
      var network = ViewerLinkMessage.Network()
      network.local = pair?.local
      if let pair { network.networkType = interfaces[pair.local] }
      network.remote = pair?.remote
      network.packets = rx.packets
      network.gaps = rx.gaps
      network.nacks = rx.nacks
      network.dropped = rx.dropped
      network.peakRiseMs = rx.peakRiseMs
      var message = ViewerLinkMessage(type: "stats", link: pair?.link.rawValue, rttMs: rtt)
      message.network = network
      let frame = message.frame()
      self?.queue.async { self?.forward(id, frame) }
    }
    viewer.onClipboard = { [weak self] data, binary in self?.queue.async { self?.forward(id, .clipboard(binary: binary, data: data)) } }
    viewer.onRdpAvailable = { [weak self] available in
      self?.queue.async { [weak self] in
        if !available { self?.sessions[id]?.rdpOwner = nil }
        self?.forwardMain(id, ViewerLinkMessage(type: available ? "rdp-available" : "rdp-unavailable").frame())
      }
    }
    viewer.onRdp = { [weak self] data in
      self?.queue.async { [weak self] in
        guard let session = self?.sessions[id], let owner = session.rdpOwner,
              data.dropFirst().prefix(4) == owner.id else { return }
        session.links[owner.key]?.send(.rdp(data))
        if data.first == 5 { session.rdpOwner = nil }
      }
    }
    viewer.onRdpUdpOpen = { [weak self] in
      self?.queue.async { self?.forwardMain(id, ViewerLinkMessage(type: "rdp-udp-open").frame()) }
    }
    viewer.onRdpUdp = { [weak self] data in
      self?.queue.async { [weak self] in
        guard let session = self?.sessions[id], let owner = session.rdpOwner else { return }
        session.links[owner.key]?.send(.rdpUdp(data))
      }
    }
    viewer.onFiles = { [weak self] data, binary in self?.queue.async { self?.filesFromPublisher(id, binary, data) } }
    let held = session.pending
    session.pending = []
    for message in held where sessions[session.id] != nil { apply(message, to: viewer, in: session) }
    broadcast(session, state: "connecting")
  }

  private func apply(_ message: StreamSignalDelivery, to viewer: ViewerSession, in session: Session) {
    let relayOnly = session.relayOnly
    switch message.kind {
    case "offer", "answer":
      // Only a description the publisher signed with the key pinned for it reaches the PeerConnection.
      switch session.identity.check(message.payload) {
      case .invalid: return finish(session, reason: "identity_invalid", notifyPeer: true)
      case .stoppedSigning: return finish(session, reason: "identity_changed", notifyPeer: true)
      case .accepted(.changed) where !session.retrust: return finish(session, reason: "identity_changed", notifyPeer: true)
      case .accepted:
        if let frame = identityFrame(session) { for link in session.links.values { link.send(frame) } }
      }
      if let sdp = message.payload?["sdp"]?.string {
        viewer.setRemoteDescription(sdp: relayOnly ? RelayOnly.strip(sdp: sdp) : sdp, type: message.kind)
      }
    case "candidate":
      if let candidate = message.payload?["candidate"]?.string, let mid = message.payload?["mid"]?.string {
        if relayOnly, !RelayOnly.allows(candidate: candidate) { return }
        viewer.addRemoteCandidate(candidate, mid: mid)
      }
    default: break
    }
  }

  private func stateChanged(_ id: String, _ state: String) {
    guard let session = sessions[id] else { return }
    log?("stream viewer \(id): peer \(state)")
    session.disconnectTimer?.cancel()
    session.disconnectTimer = nil
    switch state {
    case "connected":
      session.connectTimer?.cancel()
      session.connectTimer = nil
      broadcast(session, state: "connected")
      if let link = session.viewer?.link { forward(id, ViewerLinkMessage(type: "link", link: link.rawValue).frame()) }
    case "disconnected":
      broadcast(session, state: "connecting")
      let grace = DispatchWorkItem { [weak self] in
        guard let self, let current = sessions[id] else { return }
        finish(current, reason: "connection_lost", notifyPeer: true)
      }
      session.disconnectTimer = grace
      queue.asyncAfter(deadline: .now() + timing.disconnectGrace, execute: grace)
    case "failed": finish(session, reason: "connection_failed", notifyPeer: true)
    default: break
    }
  }

  /// window-stream maps an SSRC to its window (frames before it were dropped: ask for a keyframe);
  /// window-closed ends it.
  private func windowControl(_ id: String, _ control: ControlMessage) {
    guard let session = sessions[id] else { return }
    switch control {
    case let .windowStream(stream):
      if session.receive(stream) { session.viewer?.requestKeyframe(ssrc: UInt32(stream.ssrc)) }
    case let .windowClosed(ref):
      session.forgetWindow(UInt32(ref.windowId))
    case let .appAudio(audio): session.audioBundles[UInt32(audio.ssrc)] = audio.bundleId
    case let .appIconData(icon):
      let png = Data(base64Encoded: icon.png)
      for finish in iconWaits.removeValue(forKey: icon.bundleId) ?? [] {
        finish(PopOut(deviceId: "", macName: "", bundleId: icon.bundleId, appName: "", windowId: 0, icon: png))
      }
    default: break
    }
  }

  /// Asks the remote Mac for the app's icon, then hands the pop-out on with it (or without, after
  /// `iconWait`), once.
  private func popOut(_ request: PopOut, viewer: ViewerSession) {
    var done = false
    let finish: (PopOut) -> Void = { [weak self] arrived in
      guard !done else { return }
      done = true
      var result = request
      result.icon = arrived.icon
      self?.onPopOut?(result)
    }
    iconWaits[request.bundleId, default: []].append(finish)
    viewer.sendControl(.appIcon(.init(bundleId: request.bundleId)))
    queue.asyncAfter(deadline: .now() + iconWait) { [weak self] in
      guard let self else { return }
      iconWaits[request.bundleId] = nil
      finish(request)
    }
  }

  /// What the viewer apps show of the publisher's identity; nil while none of its offers was checked.
  private func identityFrame(_ session: Session) -> ViewerLinkFrame? {
    guard session.identity.active, let identity = session.identity.identity else { return nil }
    return ViewerLinkMessage(type: "identity", state: identity.status, sessionId: session.id,
                             pairingCode: session.identity.pairingCode).frame()
  }

  private func forwardMain(_ id: String, _ frame: ViewerLinkFrame) {
    guard let session = sessions[id] else { return }
    for (key, link) in session.links where session.mainLinks.contains(key) { link.send(frame) }
  }

  private func forwardWindow(_ id: String, ssrc: UInt32, _ video: ViewerLinkVideo) {
    guard let session = sessions[id], let stream = session.streams[ssrc] else { return }
    let windowId = UInt32(stream.windowId)
    guard let keys = session.windowLinks[windowId] else { return }
    let frame = ViewerLinkFrame.windowVideo(windowId: windowId, video: video)
    for key in keys { session.links[key]?.send(frame) }
  }

  private func forward(_ id: String, _ frame: ViewerLinkFrame) {
    guard let session = sessions[id] else { return }
    for link in session.links.values { link.send(frame) }
  }

  private func filesFromPublisher(_ id: String, _ binary: Bool, _ data: Data) {
    guard let session = sessions[id] else { return }
    deliver(session.files.fromPublisher((binary, data)), in: session)
  }

  private func deliver(_ files: [SharedFiles<ObjectIdentifier>.Out], in session: Session) {
    for out in files {
      switch out {
      case let .toPublisher(binary, data): session.viewer?.sendFiles(data, binary: binary)
      case let .toLink(key, binary, data): session.links[key]?.send(.files(binary: binary, data: data))
      }
    }
  }

  private func broadcast(_ session: Session, state: String, reason: String? = nil) {
    session.state = state
    let frame = ViewerLinkMessage(type: "state", state: state, reason: reason, sessionId: session.id).frame()
    for link in session.links.values { link.send(frame) }
  }

  private func systemKeysAsked(_ message: ViewerLinkMessage, from link: FrameSocket) {
    let key = ObjectIdentifier(link)
    guard message.taken == true, let pid = message.pid else {
      systemKeys.release(owner: key)
      return
    }
    switch systemKeys.want(owner: key, pid: pid, gestures: message.gestures ?? false) {
    case .taken: link.send(ViewerLinkMessage(type: "system-keys", taken: true).frame())
    case let .refused(missing): link.send(ViewerLinkMessage(type: "system-keys", taken: false, missing: missing).frame())
    }
  }

  private func detach(_ key: ObjectIdentifier) {
    links[key] = nil
    home?.unsubscribe(key)
    systemKeys.release(owner: key)
    guard let id = linkSession.removeValue(forKey: key), let session = sessions[id] else { return }
    session.links[key] = nil
    if let owner = session.rdpOwner, owner.key == key {
      session.viewer?.sendRdp(Data([5]) + owner.id)
      session.rdpOwner = nil
    }
    session.mainLinks.remove(key)
    session.linkBundles[key] = nil
    deliver(session.files.linkClosed(key), in: session)
    if session.links.isEmpty {
      finish(session, reason: "viewer_closed", notifyPeer: true)
      return
    }
    // Windows only this link had open stop streaming.
    for (windowId, keys) in session.windowLinks where keys.contains(key) {
      let rest = keys.subtracting([key])
      if rest.isEmpty {
        session.forgetWindow(windowId)
        session.viewer?.sendControl(.closeWindow(.init(windowId: Int(windowId))))
      } else {
        session.windowLinks[windowId] = rest
      }
    }
  }

  private func localNetworkRefused() {
    for session in sessions.values where session.viewer != nil && session.connectTimer != nil && session.localNetworkTimer == nil {
      // A relay can still get through where the local network cannot.
      if session.relays?.servers.contains(where: { $0.kind != .stun }) == true { continue }
      log?("stream viewer \(session.id): macOS refused local network traffic")
      let id = session.id
      let work = DispatchWorkItem { [weak self] in
        guard let self, let current = sessions[id], current.connectTimer != nil else { return }
        finish(current, reason: "local_network_denied", notifyPeer: true)
        onLocalNetworkDenied?()
      }
      session.localNetworkTimer = work
      queue.asyncAfter(deadline: .now() + timing.localNetworkGrace, execute: work)
    }
  }

  private func finish(_ session: Session, reason: String, notifyPeer: Bool) {
    guard sessions.removeValue(forKey: session.id) != nil else { return }
    showingChanged()
    idsLock.withLock { _ = ids.remove(session.id) }
    session.connectTimer?.cancel()
    session.disconnectTimer?.cancel()
    session.localNetworkTimer?.cancel()
    session.relays?.close()
    if notifyPeer { send(StreamSignal(kind: "close", sessionId: session.id, targetDeviceId: session.peer)) }
    log?("stream viewer \(session.id) ended: \(reason)")
    broadcast(session, state: "ended", reason: reason)
    for key in session.links.keys { linkSession[key] = nil }
    session.viewer?.close()
  }
}
