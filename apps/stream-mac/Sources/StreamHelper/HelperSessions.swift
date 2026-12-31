import Foundation
import StreamGateway
import StreamProtocol
import StreamPublisher

/// The helper's publishing sessions over its own Device Gateway connection, as
/// sessions/sessionManager.ts runs the publisher role: an `open` starts a session (a viewer reopening
/// replaces its previous one), offer/answer/candidate signals reach its PeerConnection, and it ends
/// when the peer closes or rejects, when it never connects, when its connection stays down, or when
/// the app says so. A guest (someone the owner gave a grant) is let in by the grant instead of the
/// dialog, kept to what it allows, and ends with it.
public final class HelperSessions: SessionHost, @unchecked Sendable {
  public struct Timing: Sendable {
    public var connectTimeout: TimeInterval
    public var disconnectGrace: TimeInterval
    /// How long a session macOS keeps off the local network may still connect another way.
    public var localNetworkGrace: TimeInterval
    public static let standard = Timing(connectTimeout: 30, disconnectGrace: 10, localNetworkGrace: 5)
    public init(connectTimeout: TimeInterval, disconnectGrace: TimeInterval, localNetworkGrace: TimeInterval = 5) {
      self.connectTimeout = connectTimeout; self.disconnectGrace = disconnectGrace; self.localNetworkGrace = localNetworkGrace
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
    var windows: [String] = []
    var connectTimer: DispatchWorkItem?
    var disconnectTimer: DispatchWorkItem?
    var localNetworkTimer: DispatchWorkItem?
    var hasRelay = false
    var localNetworkBlocked = false
    var relays: TurnRelays?
    let guest: StreamGuest?
    var guestTimer: DispatchWorkItem?

    init(id: String, peer: String, rtc: PublisherSession, guest: StreamGuest?) {
      self.id = id; self.peer = peer; self.rtc = rtc; self.guest = guest
      startedAt = (Date().timeIntervalSince1970 * 1000).rounded()
    }
  }

  public var onChange: (@Sendable () -> Void)?
  /// Whether this viewer may see the desktop (the app asks, or knows the viewer).
  public var requestConsent: (@Sendable (_ viewerDeviceId: String, _ viewerName: String, _ credential: String?) async -> ConsentResult)?
  public var log: (@Sendable (String) -> Void)?
  /// A session ended and its publisher and PeerConnection are closed.
  public var onClosed: (@Sendable (String) -> Void)?
  /// macOS refused this Mac's local network traffic and no relay could stand in.
  public var onLocalNetworkDenied: (@Sendable () -> Void)?
  /// Keeps ICE on one local address (tests use 127.0.0.1); nil uses every interface.
  public var bindAddress: String?

  private let queue = DispatchQueue(label: "lobehub.stream.helper.sessions")
  private let send: @Sendable (StreamSignal) -> Void
  private let timing: Timing
  private let makeOptions: @Sendable () -> DesktopPublisherOptions
  private var sessions: [String: Session] = [:]
  /// A token still good for minutes must not let a guest the person here disconnected straight back in.
  private let refusedGrants: RefusedGrants
  /// The gateway takes no token good for longer, so neither does a Mac whose clock runs behind.
  static let maxGuestSeconds: TimeInterval = 15 * 60

  /// `send` goes out over the helper's gateway connection; `makeOptions` configures each session's
  /// publisher (its consent is filled in here). `refusedGrantsFile` keeps the grants ended here across
  /// restarts.
  public init(send: @escaping @Sendable (StreamSignal) -> Void, timing: Timing = .standard, refusedGrantsFile: URL? = nil,
              makeOptions: @escaping @Sendable () -> DesktopPublisherOptions = {
                DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) })
              }) {
    self.send = send; self.timing = timing; self.makeOptions = makeOptions
    refusedGrants = RefusedGrants(file: refusedGrantsFile)
  }

  public var publishing: [PublishingSession] {
    queue.sync {
      sessions.values.compactMap { session in
        session.viewerName.map {
          PublishingSession(id: session.id, source: session.source, startedAt: session.startedAt, viewerName: $0,
                            windows: session.windows.isEmpty ? nil : session.windows, guest: session.guest?.allowed)
        }
      }.sorted { $0.startedAt < $1.startedAt }
    }
  }

  public func handle(_ delivery: StreamSignalDelivery) { queue.async { self.onSignal(delivery) } }

  /// One line of libdatachannel's log (warnings and up), which is where libjuice reports a refused send.
  public func libraryLogged(_ line: String) {
    // Local Network privacy refuses LAN sends with EHOSTUNREACH (65); ICE keeps checking regardless.
    guard line.contains("Send failed, errno=65") else { return }
    queue.async { self.localNetworkRefused() }
  }

  public func end(sessionId: String) {
    queue.async {
      guard let session = self.sessions[sessionId] else { return }
      if let guest = session.guest, !self.refusedGrants.add(guest.grantId) {
        self.log?("could not save the grant refused here; it is refused until this helper restarts")
      }
      self.finish(session, reason: "disconnected_on_host", notifyPeer: true)
    }
  }

  /// The gateway connection is new, and with it the gateway's record of who is watching is gone: a
  /// grant taken back now would not reach a guest that streams on, so guests open again. The gateway
  /// has no session left to pass the reason on in: the guest sees its connection lost.
  public func gatewayConnected() {
    queue.async {
      for session in self.sessions.values where session.guest != nil {
        self.finish(session, reason: "host_reconnected", notifyPeer: true)
      }
    }
  }

  public func takeBackWindows() {
    queue.async { for session in self.sessions.values { session.publisher?.takeBackWindows() } }
  }

  /// Ends every session and returns once each publisher has closed (re-locking the Mac it unlocked,
  /// letting go of held keys): the helper may exit right after.
  /// `host_restarting`: this helper makes way for a new one, and the viewer opens again.
  static let reasonsTold: Set<String> = ["host_restarting"]
  /// Told to a guest, who has to know whether asking again makes sense.
  static let reasonsToldGuests: Set<String> = ["disconnected_on_host", "grant_expired", "host_reconnected"]

  public func endAll(reason: String) {
    let ended = queue.sync { Array(sessions.values).compactMap { finish($0, reason: reason, notifyPeer: true, closeLater: false) } }
    for session in ended { close(session) }
  }

  // MARK: - On `queue`

  private func onSignal(_ message: StreamSignalDelivery) {
    if message.kind == "open" {
      if let reason = refusal(of: message) {
        log?("stream session \(message.sessionId): guest turned down: \(reason)")
        send(StreamSignal(kind: "reject", payload: .object(["reason": .string(reason)]),
                          sessionId: message.sessionId, targetDeviceId: message.fromDeviceId))
        return
      }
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
    case "guest_renewed":
      if let guest = message.guest, guest.grantId == session.guest?.grantId { endGuest(session, at: guest.expiresAt) }
    case "close": finish(session, reason: message.payload?["reason"]?.string ?? "peer_closed", notifyPeer: false)
    case "reject": finish(session, reason: message.rejectReason ?? "rejected", notifyPeer: false)
    default: break
    }
  }

  /// Why this open is not let in, before anything starts.
  private func refusal(of open: StreamSignalDelivery) -> String? {
    guard let guest = open.guest else {
      // Named a guest by the gateway without the grant that says what it may do.
      return open.fromDeviceId.hasPrefix("guest:") ? "not_granted" : nil
    }
    if refusedGrants.contains(guest.grantId) { return "disconnected_on_host" }
    return guest.expiresAt <= Date().timeIntervalSince1970 * 1000 ? "grant_expired" : nil
  }

  /// Ends the guest here when its grant runs out, whether or not the gateway can still be heard.
  private func endGuest(_ session: Session, at expiresAt: Double) {
    session.guestTimer?.cancel()
    let sessionId = session.id
    let work = DispatchWorkItem { [weak self] in
      guard let self, let current = sessions[sessionId] else { return }
      finish(current, reason: "grant_expired", notifyPeer: true)
    }
    session.guestTimer = work
    let left = min(max(0, expiresAt / 1000 - Date().timeIntervalSince1970), Self.maxGuestSeconds)
    // The wall clock's: time the Mac sleeps counts too.
    queue.asyncAfter(wallDeadline: .now() + left, execute: work)
  }

  private func start(_ open: StreamSignalDelivery) {
    // TURN over TLS and UDP behind loopback tunnels; libjuice cannot speak TLS itself.
    let relays = TurnRelays.prepare(open.iceServers ?? [])
    let servers = relays.servers
    guard let rtc = PublisherSession(iceServers: servers, bindAddress: bindAddress) else {
      relays.close()
      log?("stream session \(open.sessionId): could not create a PeerConnection: \(PublisherSession.lastError)")
      send(StreamSignal(kind: "reject", payload: .object(["reason": .string("publisher_failed")]),
                        sessionId: open.sessionId, targetDeviceId: open.fromDeviceId))
      return
    }
    let guest = open.guest
    let session = Session(id: open.sessionId, peer: open.fromDeviceId, rtc: rtc, guest: guest)
    session.relays = relays
    session.hasRelay = open.relayUnavailable != true && servers.contains { $0.kind != .stun }
    sessions[session.id] = session
    if let guest { endGuest(session, at: guest.expiresAt) }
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
    options.guest = guest?.allowed
    let ask = requestConsent
    options.requestConsent = { viewerName, credential in
      // The owner agreed to this grant where it was asked for; nobody need be at this Mac.
      if guest != nil { return ConsentAnswer(granted: true) }
      guard let ask else { return ConsentAnswer(granted: false) }
      let result = await ask(peer, viewerName, credential)
      return ConsentAnswer(granted: result.granted, credential: result.credential)
    }
    let previous = options.onPublishing
    options.onPublishing = { [weak self] viewerName, source in
      // A guest goes by the name of its account, not by what its app calls itself.
      let shown = guest?.name ?? viewerName
      previous?(shown, source)
      self?.queue.async { self?.publishingChanged(sessionId, viewerName: shown, source: source) }
    }
    options.onWindows = { [weak self] titles in
      self?.queue.async {
        guard let self, let session = self.sessions[sessionId] else { return }
        session.windows = titles
        self.onChange?()
      }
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
      session.localNetworkTimer?.cancel()
      session.localNetworkTimer = nil
      session.localNetworkBlocked = false
    // Closed from the other end: its own word on why may still be on its way, or never come.
    case "disconnected", "closed":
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

  /// The sessions still connecting with no relay to fall back on are rejected after a grace period
  /// (one unreachable interface, a VPN route say, does not rule out a reflexive candidate).
  private func localNetworkRefused() {
    for session in sessions.values where session.connectTimer != nil && !session.hasRelay && !session.localNetworkBlocked {
      session.localNetworkBlocked = true
      log?("stream session \(session.id): macOS refused local network traffic")
      let sessionId = session.id
      let work = DispatchWorkItem { [weak self] in
        guard let self, let current = sessions[sessionId], current.localNetworkBlocked else { return }
        // A reject rather than a close, so the viewer knows which Mac to fix.
        send(StreamSignal(kind: "reject", payload: .object(["reason": .string("peer_local_network_denied")]),
                          sessionId: sessionId, targetDeviceId: current.peer))
        finish(current, reason: "local_network_denied", notifyPeer: false)
        onLocalNetworkDenied?()
      }
      session.localNetworkTimer = work
      queue.asyncAfter(deadline: .now() + timing.localNetworkGrace, execute: work)
    }
  }

  /// Removes the session and tells the peer, then closes it off this queue (closing waits on the
  /// publisher's own queue); with `closeLater` false the caller closes the session it returns.
  @discardableResult
  private func finish(_ session: Session, reason: String, notifyPeer: Bool, closeLater: Bool = true) -> Session? {
    guard sessions.removeValue(forKey: session.id) != nil else { return nil }
    session.connectTimer?.cancel()
    session.disconnectTimer?.cancel()
    session.localNetworkTimer?.cancel()
    session.guestTimer?.cancel()
    session.relays?.close()
    if notifyPeer {
      // A reason the viewer acts on goes with a reject; a plain close reads as the Mac ending it.
      send(Self.reasonsTold.contains(reason) || (session.guest != nil && Self.reasonsToldGuests.contains(reason))
        ? StreamSignal(kind: "reject", payload: .object(["reason": .string(reason)]), sessionId: session.id, targetDeviceId: session.peer)
        : StreamSignal(kind: "close", sessionId: session.id, targetDeviceId: session.peer))
    }
    log?("stream session \(session.id) ended: \(reason)")
    if session.viewerName != nil { onChange?() }
    guard closeLater else { return session }
    DispatchQueue.global().async { self.close(session) }
    return session
  }

  private func close(_ session: Session) {
    session.publisher?.close()
    session.rtc.close()
    onClosed?(session.id)
  }
}

extension StreamGuest {
  /// Control only when the grant says exactly that.
  var allowed: GuestAccess { access == GuestAccess.control.rawValue ? .control : .view }
}

/// transport/iceServers.ts toRtcIceServers: WebRTC ICE server entries in libdatachannel's structured
/// form, which keeps credentials out of URL parsing. libjuice skips TCP/TLS; the Electron publisher
/// tunnels TURN over TLS through a loopback UDP port, which this one does not yet.
public enum RtcIceServers {
  /// What libjuice can use directly: no stuns:, no turns:.
  public static func from(_ servers: [IceServer]) -> [RtcIceServer] {
    endpoints(servers).filter { $0.kind != .turnTls }
  }

  /// Every usable entry, turns: (TLS) included for TurnRelays to tunnel.
  public static func endpoints(_ servers: [IceServer]) -> [RtcIceServer] {
    servers.flatMap { server in
      server.urls.compactMap { url -> RtcIceServer? in
        guard let match = url.wholeMatch(of: /(?i)(stuns?|turns?):([^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?/) else { return nil }
        let scheme = match.1.lowercased()
        if scheme == "stuns" { return nil }
        if scheme == "turns" {
          return RtcIceServer(hostname: String(match.2), port: match.3.flatMap { UInt16($0) } ?? 5349, kind: .turnTls,
                              username: server.username, password: server.credential)
        }
        let port = match.3.flatMap { UInt16($0) } ?? 3478
        if scheme == "stun" { return RtcIceServer(hostname: String(match.2), port: port, kind: .stun) }
        return RtcIceServer(hostname: String(match.2), port: port, kind: match.4?.lowercased() == "tcp" ? .turnTcp : .turnUdp,
                            username: server.username, password: server.credential)
      }
    }
  }
}
