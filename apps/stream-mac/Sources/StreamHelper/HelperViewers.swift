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

  private final class Session {
    let id: String
    let peer: String
    var relayOnly: Bool
    var viewer: ViewerSession?
    var pending: [StreamSignalDelivery] = []
    var links: [ObjectIdentifier: FrameSocket] = [:]
    var state = "opening"
    var connectTimer: DispatchWorkItem?
    var disconnectTimer: DispatchWorkItem?
    var relays: TurnRelays?
    var localNetworkTimer: DispatchWorkItem?
    init(id: String, peer: String, relayOnly: Bool) { self.id = id; self.peer = peer; self.relayOnly = relayOnly }
  }

  public var log: (@Sendable (String) -> Void)?
  /// macOS refused this helper's traffic on the local network while a session could only connect
  /// there: LobeHub guides the person here to Local Network in System Settings.
  public var onLocalNetworkDenied: (@Sendable () -> Void)?
  /// Keeps ICE on one local address (tests use 127.0.0.1); nil uses every interface.
  public var bindAddress: String?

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
      if message.type == "open", let deviceId = message.deviceId {
        open(deviceId, relayOnly: message.relayOnly ?? false, link: link)
        return
      }
      guard let session = linkSession[key].flatMap({ sessions[$0] }), let viewer = session.viewer else { return }
      switch message.type {
      case "control":
        if let data = message.message?.data, let control = StreamProtocol.parseControl(data) { viewer.sendControl(control) }
      case "input":
        if let data = message.message?.data, let input = try? JSONDecoder().decode(InputMessage.self, from: data) { viewer.sendInput(input) }
      case "keyframe": viewer.requestKeyframe()
      case "close": finish(session, reason: "viewer_closed", notifyPeer: true)
      default: break
      }
    case let .clipboard(binary, data):
      linkSession[key].flatMap { sessions[$0] }?.viewer?.sendClipboard(data, binary: binary)
    case let .files(binary, data):
      linkSession[key].flatMap { sessions[$0] }?.viewer?.sendFiles(data, binary: binary)
    case .video, .audio: break
    }
  }

  private func open(_ deviceId: String, relayOnly: Bool, link: FrameSocket) {
    let key = ObjectIdentifier(link)
    if let existing = sessions.values.first(where: { $0.peer == deviceId }) {
      existing.links[key] = link
      linkSession[key] = existing.id
      link.send(ViewerLinkMessage(type: "state", state: existing.state).frame())
      // A viewer app joining a running session needs a keyframe to start decoding.
      existing.viewer?.requestKeyframe()
      return
    }
    let session = Session(id: UUID().uuidString.lowercased(), peer: deviceId, relayOnly: relayOnly)
    session.links[key] = link
    linkSession[key] = session.id
    sessions[session.id] = session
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
      if let viewer = session.viewer { apply(message, to: viewer, relayOnly: session.relayOnly) } else { session.pending.append(message) }
    case "close": finish(session, reason: "peer_closed", notifyPeer: false)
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
    // Relay only: neither end learns a direct address of the other, so the two can meet only via TURN.
    viewer.onLocalDescription = { [send] sdp, type in
      let sdp = relayOnly ? RelayOnly.strip(sdp: sdp) : sdp
      send(StreamSignal(kind: type == "offer" ? "offer" : "answer", payload: .object(["sdp": .string(sdp), "type": .string(type)]),
                        sessionId: id, targetDeviceId: peer))
    }
    viewer.onLocalCandidate = { [send] candidate, mid in
      if relayOnly, !RelayOnly.allows(candidate: candidate) { return }
      send(StreamSignal(kind: "candidate", payload: .object(["candidate": .string(candidate), "mid": .string(mid)]), sessionId: id, targetDeviceId: peer))
    }
    viewer.onState = { [weak self] state in self?.queue.async { self?.stateChanged(id, state) } }
    viewer.onAccessUnit = { [weak self] received in
      let video = ViewerLinkVideo(codec: received.codec == .h264 ? .h264 : .h265, key: received.unit.key,
                                  timestamp: received.unit.timestamp, nalUnits: received.unit.nalUnits)
      self?.queue.async { self?.forward(id, .video(video)) }
    }
    viewer.onAudio = { [weak self] data, timestamp in self?.queue.async { self?.forward(id, .audio(timestamp: timestamp, packet: data)) } }
    viewer.onControl = { [weak self] control in
      let frame = ViewerLinkMessage(type: "control", message: JSONObject(StreamProtocol.encode(control))).frame()
      self?.queue.async { self?.forward(id, frame) }
    }
    viewer.onControlOpen = { [weak self] in self?.queue.async { self?.forward(id, ViewerLinkMessage(type: "control-open").frame()) } }
    viewer.onClipboard = { [weak self] data, binary in self?.queue.async { self?.forward(id, .clipboard(binary: binary, data: data)) } }
    viewer.onFiles = { [weak self] data, binary in self?.queue.async { self?.forward(id, .files(binary: binary, data: data)) } }
    for held in session.pending { apply(held, to: viewer, relayOnly: relayOnly) }
    session.pending = []
    broadcast(session, state: "connecting")
  }

  private func apply(_ message: StreamSignalDelivery, to viewer: ViewerSession, relayOnly: Bool) {
    switch message.kind {
    case "offer", "answer":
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

  private func forward(_ id: String, _ frame: ViewerLinkFrame) {
    guard let session = sessions[id] else { return }
    for link in session.links.values { link.send(frame) }
  }

  private func broadcast(_ session: Session, state: String, reason: String? = nil) {
    session.state = state
    let frame = ViewerLinkMessage(type: "state", state: state, reason: reason).frame()
    for link in session.links.values { link.send(frame) }
  }

  private func detach(_ key: ObjectIdentifier) {
    links[key] = nil
    guard let id = linkSession.removeValue(forKey: key), let session = sessions[id] else { return }
    session.links[key] = nil
    if session.links.isEmpty { finish(session, reason: "viewer_closed", notifyPeer: true) }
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
