import Foundation
import StreamGateway
import StreamProtocol
import StreamPublisher

/// The helper's publishing sessions over its own Device Gateway connection, as
/// sessions/sessionManager.ts runs the publisher role: an `open` starts a session (a viewer reopening
/// replaces its previous one), offer/answer/candidate signals reach its PeerConnection, and it ends
/// when the peer closes or rejects, when it never connects, when its connection stays down, or when
/// the app says so.
public final class HelperSessions: SessionHost, @unchecked Sendable {
  public struct Timing: Sendable {
    public var connectTimeout: TimeInterval
    public var disconnectGrace: TimeInterval
    public static let standard = Timing(connectTimeout: 30, disconnectGrace: 10)
    public init(connectTimeout: TimeInterval, disconnectGrace: TimeInterval) {
      self.connectTimeout = connectTimeout; self.disconnectGrace = disconnectGrace
    }
  }

  private final class Session {
    let id: String
    let peer: String
    let startedAt: Double
    let rtc: PublisherSession
    var publisher: DesktopPublisher?
    var viewerName: String?
    var source: PublishingSession.Source?
    var connectTimer: DispatchWorkItem?
    var disconnectTimer: DispatchWorkItem?

    init(id: String, peer: String, rtc: PublisherSession) {
      self.id = id; self.peer = peer; self.rtc = rtc
      startedAt = (Date().timeIntervalSince1970 * 1000).rounded()
    }
  }

  public var onChange: (@Sendable () -> Void)?
  /// Whether this viewer may see the desktop (the app asks, or knows the viewer).
  public var requestConsent: (@Sendable (_ viewerDeviceId: String, _ viewerName: String, _ credential: String?) async -> ConsentResult)?
  public var log: (@Sendable (String) -> Void)?
  /// Keeps ICE on one local address (tests use 127.0.0.1); nil uses every interface.
  public var bindAddress: String?

  private let queue = DispatchQueue(label: "lobehub.stream.helper.sessions")
  private let send: @Sendable (StreamSignal) -> Void
  private let timing: Timing
  private let makeOptions: @Sendable () -> DesktopPublisherOptions
  private var sessions: [String: Session] = [:]

  /// `send` goes out over the helper's gateway connection; `makeOptions` configures each session's
  /// publisher (its consent is filled in here).
  public init(send: @escaping @Sendable (StreamSignal) -> Void, timing: Timing = .standard,
              makeOptions: @escaping @Sendable () -> DesktopPublisherOptions = {
                DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) })
              }) {
    self.send = send; self.timing = timing; self.makeOptions = makeOptions
  }

  public var publishing: [PublishingSession] {
    queue.sync {
      sessions.values.compactMap { session in
        session.viewerName.map { PublishingSession(id: session.id, source: session.source, startedAt: session.startedAt, viewerName: $0) }
      }.sorted { $0.startedAt < $1.startedAt }
    }
  }

  public func handle(_ delivery: StreamSignalDelivery) { queue.async { self.onSignal(delivery) } }

  public func end(sessionId: String) {
    queue.async { if let session = self.sessions[sessionId] { self.finish(session, reason: "disconnected_on_host", notifyPeer: true) } }
  }

  public func endAll(reason: String) {
    queue.sync { for session in Array(sessions.values) { finish(session, reason: reason, notifyPeer: true) } }
  }

  // MARK: - On `queue`

  private func onSignal(_ message: StreamSignalDelivery) {
    if message.kind == "open" {
      for session in sessions.values where session.peer == message.fromDeviceId {
        finish(session, reason: "replaced", notifyPeer: false)
      }
      start(message)
      return
    }
    guard let session = sessions[message.sessionId], session.peer == message.fromDeviceId else { return }
    switch message.kind {
    case "offer", "answer":
      if let sdp = message.payload?["sdp"]?.string { session.rtc.setRemoteDescription(sdp: sdp, type: message.kind) }
    case "candidate":
      if let candidate = message.payload?["candidate"]?.string, let mid = message.payload?["mid"]?.string {
        session.rtc.addRemoteCandidate(candidate, mid: mid)
      }
    case "close": finish(session, reason: "peer_closed", notifyPeer: false)
    case "reject": finish(session, reason: message.rejectReason ?? "rejected", notifyPeer: false)
    default: break
    }
  }

  private func start(_ open: StreamSignalDelivery) {
    let servers = RtcIceServers.from(open.iceServers ?? [])
    guard let rtc = PublisherSession(iceServers: servers, bindAddress: bindAddress) else {
      log?("stream session \(open.sessionId): could not create a PeerConnection: \(PublisherSession.lastError)")
      send(StreamSignal(kind: "reject", payload: .object(["reason": .string("publisher_failed")]),
                        sessionId: open.sessionId, targetDeviceId: open.fromDeviceId))
      return
    }
    let session = Session(id: open.sessionId, peer: open.fromDeviceId, rtc: rtc)
    sessions[session.id] = session
    log?("stream session \(session.id): opened by \(session.peer), \(servers.count) ICE server(s)")

    let sessionId = session.id, peer = session.peer
    rtc.onLocalDescription = { [send] sdp, type in
      send(StreamSignal(kind: type == "offer" ? "offer" : "answer",
                        payload: .object(["sdp": .string(sdp), "type": .string(type)]), sessionId: sessionId, targetDeviceId: peer))
    }
    rtc.onLocalCandidate = { [send] candidate, mid in
      send(StreamSignal(kind: "candidate", payload: .object(["candidate": .string(candidate), "mid": .string(mid)]),
                        sessionId: sessionId, targetDeviceId: peer))
    }
    rtc.onState = { [weak self] state in self?.queue.async { self?.stateChanged(sessionId, state) } }

    var options = makeOptions()
    if let quota = open.relayQuota {
      options.relayBitrateMbps = quota.bitrateMbps
      options.relayFileBytes = quota.fileBytes
    }
    let ask = requestConsent
    options.requestConsent = { viewerName, credential in
      guard let ask else { return ConsentAnswer(granted: false) }
      let result = await ask(peer, viewerName, credential)
      return ConsentAnswer(granted: result.granted, credential: result.credential)
    }
    let previous = options.onPublishing
    options.onPublishing = { [weak self] viewerName, source in
      previous?(viewerName, source)
      self?.queue.async { self?.publishingChanged(sessionId, viewerName: viewerName, source: source) }
    }
    session.publisher = DesktopPublisher(session: rtc, options: options)

    let timeout = DispatchWorkItem { [weak self] in
      guard let self, let current = sessions[sessionId] else { return }
      finish(current, reason: "connect_timeout", notifyPeer: true)
    }
    session.connectTimer = timeout
    queue.asyncAfter(deadline: .now() + timing.connectTimeout, execute: timeout)
    rtc.start()
  }

  private func stateChanged(_ sessionId: String, _ state: String) {
    guard let session = sessions[sessionId] else { return }
    log?("stream session \(sessionId): peer \(state)")
    session.disconnectTimer?.cancel()
    session.disconnectTimer = nil
    switch state {
    case "connected":
      session.connectTimer?.cancel()
      session.connectTimer = nil
    case "disconnected":
      let grace = DispatchWorkItem { [weak self] in
        guard let self, let current = sessions[sessionId] else { return }
        finish(current, reason: "connection_lost", notifyPeer: true)
      }
      session.disconnectTimer = grace
      queue.asyncAfter(deadline: .now() + timing.disconnectGrace, execute: grace)
    case "failed": finish(session, reason: "connection_failed", notifyPeer: true)
    default: break
    }
  }

  private func publishingChanged(_ sessionId: String, viewerName: String, source: PublishingSource?) {
    guard let session = sessions[sessionId] else { return }
    session.viewerName = viewerName
    session.source = source.map { PublishingSession.Source(kind: $0.kind, name: $0.name) }
    onChange?()
  }

  private func finish(_ session: Session, reason: String, notifyPeer: Bool) {
    guard sessions.removeValue(forKey: session.id) != nil else { return }
    session.connectTimer?.cancel()
    session.disconnectTimer?.cancel()
    if notifyPeer { send(StreamSignal(kind: "close", sessionId: session.id, targetDeviceId: session.peer)) }
    log?("stream session \(session.id) ended: \(reason)")
    let publisher = session.publisher
    let rtc = session.rtc
    // Closing waits on the publisher's own queue; not from inside a callback of this one.
    DispatchQueue.global().async {
      publisher?.close()
      rtc.close()
    }
    if session.viewerName != nil { onChange?() }
  }
}

/// transport/iceServers.ts toRtcIceServers: WebRTC ICE server entries in libdatachannel's structured
/// form, which keeps credentials out of URL parsing. libjuice skips TCP/TLS; the Electron publisher
/// tunnels TURN over TLS through a loopback UDP port, which this one does not yet.
public enum RtcIceServers {
  public static func from(_ servers: [IceServer]) -> [RtcIceServer] {
    servers.flatMap { server in
      server.urls.compactMap { url -> RtcIceServer? in
        guard let match = url.wholeMatch(of: /(?i)(stuns?|turns?):([^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?/) else { return nil }
        let scheme = match.1.lowercased()
        if scheme == "stuns" || scheme == "turns" { return nil }
        let port = match.3.flatMap { UInt16($0) } ?? 3478
        if scheme == "stun" { return RtcIceServer(hostname: String(match.2), port: port, kind: .stun) }
        return RtcIceServer(hostname: String(match.2), port: port, kind: match.4?.lowercased() == "tcp" ? .turnTcp : .turnUdp,
                            username: server.username, password: server.credential)
      }
    }
  }
}
