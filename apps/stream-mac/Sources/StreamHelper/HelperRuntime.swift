import CryptoKit
import Foundation
import StreamProtocol

/// The helper's Device Gateway connection, as the runtime drives it.
public protocol GatewayConnector: AnyObject, Sendable {
  var onReady: (@Sendable (Bool) -> Void)? { get set }
  func connect(_ config: HelperGatewayConfig)
  func updateToken(_ token: String)
  func disconnect()
}

/// The publishing sessions the helper runs.
public protocol SessionHost: AnyObject, Sendable {
  var publishing: [PublishingSession] { get }
  var onChange: (@Sendable () -> Void)? { get set }
  func end(sessionId: String)
  func endAll(reason: String)
  /// The streamed windows go back where they were and stop streaming.
  func takeBackWindows()
}

public extension SessionHost {
  func takeBackWindows() {}
}

public struct ConsentResult: Equatable, Sendable {
  public var granted: Bool
  public var credential: String?
  public init(granted: Bool, credential: String?) { self.granted = granted; self.credential = credential }
}

/// What the helper's own menu bar item shows: who is viewing this Mac, while LobeHub is not there to
/// show it in its streaming indicator (quit, restarting, or crashed, for up to the grace period).
public struct HelperIndicator: Equatable, Sendable {
  public var appPresent: Bool
  public var sessions: [PublishingSession]
  /// While LobeHub is away; and whenever windows are streamed on their own, which only this item
  /// lists and takes back.
  public var visible: Bool { !sessions.isEmpty && (!appPresent || sessions.contains { !($0.windows ?? []).isEmpty }) }
}

/// The helper's side of the link to LobeHub's main process, under the process model approved for
/// the stream host daemon: follow the app's sign-in, ask it for consent (or, while it is away, admit
/// only known unattended viewers), mirror the sessions into its streaming indicator, and outlive it
/// only across a restart. `stop` ends everything; an app that does not come back within the grace
/// period ends everything too; `retire` exits once the last session ends.
public final class HelperRuntime: StreamIdentityAuthority, @unchecked Sendable {
  private let queue = DispatchQueue(label: "lobehub.stream.helper")
  private let socketPath: String
  private let helperVersion: String
  private let gateway: GatewayConnector
  private let sessions: SessionHost
  private let grace: TimeInterval
  private let exit: @Sendable (Int32) -> Void
  private let peers: PeerCheck
  /// Ends this helper's viewing sessions too when it stops for good.
  private let ending: @Sendable (String) -> Void

  private var server: LineServer?
  private var app: LineLink?
  /// Every accepted connection until it closes: nothing else holds them.
  private var links: [ObjectIdentifier: LineLink] = [:]
  private var config: HelperGatewayConfig?
  private var ready = false
  private var viewers: [String: UnattendedViewer] = [:]
  private let credentialLock = NSLock()
  /// What other Macs issued this device (the app keeps them; the viewer apps' sessions use them).
  private var credentials: [String: String] = [:]
  /// The Macs whose credentials other Macs issued while this helper ran: only those are newer than
  /// what the app keeps. Ones the app handed over and then forgot (revoke-all) are not handed back.
  private var issuedHere: Set<String> = []
  private var pending: [Int: CheckedContinuation<ConsentResult, Never>] = [:]
  private var pendingViewers: [Int: (deviceId: String, credential: String?, identity: ConsentIdentity)] = [:]
  /// Consent requests whose viewer is told to show the six digits once the app compares them.
  private var pendingCodes: [Int: @Sendable () -> Void] = [:]
  private var pendingSigns: [Int: CheckedContinuation<StreamIdentity?, Never>] = [:]
  /// How long the app may take to sign before the description goes out unsigned.
  private let signTimeout: TimeInterval
  /// What the sessions' queues read without this queue: who this device is, whether the app is
  /// there and signs, and the pinned keys.
  private let identityLock = NSLock()
  private var identityDeviceId: String?
  private var identityAppPresent = false
  private var identityAppSigns = false
  private var peerRecords: [String: PeerIdentityRecord] = [:]
  private var nextRequestId = 1
  private var retiring = false
  private var exited = false
  private var graceTimer: DispatchWorkItem?
  private var lastIndicator: HelperIndicator?

  /// The menu bar item's contents changed. Called on the runtime's queue.
  public var onIndicator: (@Sendable (HelperIndicator) -> Void)?
  /// Whether a viewer app still shows another Mac (a retiring helper waits for those too).
  public var isViewing: @Sendable () -> Bool = { false }

  /// The Macs shown changed: a retiring helper may be done.
  public func viewingChanged() { queue.async { if self.retiring && self.idle { self.finish() } } }

  /// Nothing published, nothing shown: an update may replace this helper.
  private var idle: Bool { sessions.publishing.isEmpty && !isViewing() }

  /// The app asked to show another Mac (open-viewer).
  /// The app asked for the permissions window (in its language); called on the runtime's queue.
  public var onShowPermissions: (@Sendable (_ locale: String?) -> Void)?
  /// The app asked to show or close LobeHub's consent panel; called on the runtime's queue.
  public var onConsentPanel: (@Sendable (ConsentPanelCommand) -> Void)?

  /// What the person pressed in consent panel `requestId` (nil: closed), for the app; any queue.
  public func answerConsentPanel(_ requestId: Int, choice: String?) {
    queue.async {
      guard let app = self.app else { return }
      self.send(.consentAnswer(requestId: requestId, choice: choice), to: app)
    }
  }
  public var onOpenViewer: (@Sendable (_ deviceId: String, _ name: String, _ relayOnly: Bool, _ udid: String?, _ retrust: Bool) -> Void)?
  /// The sign-in the app handed over changed (a new token included); nil when signed out.
  public var onGatewayConfig: (@Sendable (HelperGatewayConfig?) -> Void)?

  public init(socketPath: String, helperVersion: String, gateway: GatewayConnector, sessions: SessionHost,
              graceAfterAppLeaves: TimeInterval = 120, peers: PeerCheck = .anyone, signTimeout: TimeInterval = 5,
              ending: @escaping @Sendable (String) -> Void = { _ in }, exit: @escaping @Sendable (Int32) -> Void) {
    self.signTimeout = signTimeout
    self.socketPath = socketPath
    self.helperVersion = helperVersion
    self.gateway = gateway
    self.sessions = sessions
    self.grace = graceAfterAppLeaves
    self.peers = peers
    self.ending = ending
    self.exit = exit
    gateway.onReady = { [weak self] ready in self?.queue.async { self?.gatewayReady(ready) } }
    sessions.onChange = { [weak self] in self?.queue.async { self?.sessionsChanged() } }
  }

  public func start() throws {
    try queue.sync {
      server = try LineServer(path: socketPath, queue: queue, admit: { [peers] fd in peers.allows(socket: fd) }) { [weak self] link in self?.accept(link) }
      startGrace()
    }
  }

  /// For tests and orderly teardown: closes the socket without exiting.
  public func shutdown() {
    queue.sync {
      graceTimer?.cancel()
      links.values.forEach { $0.close() }
      server?.close()
      server = nil
    }
  }

  public var hasApp: Bool { queue.sync { app != nil } }

  /// Disconnects one viewer, from the helper's menu bar item.
  public func endSession(_ sessionId: String) { queue.async { self.sessions.end(sessionId: sessionId) } }

  /// The menu bar's Take Back Windows.
  /// The credential that Mac issued this device, for a viewer app's hello.
  public func viewerCredential(for deviceId: String) -> String? { credentialLock.withLock { credentials[deviceId] } }

  /// That Mac issued this device a credential: used from now on, and handed to the app to keep.
  public func saveViewerCredential(deviceId: String, credential: String) {
    let ids = credentialLock.withLock {
      credentials[deviceId] = credential
      issuedHere.insert(deviceId)
      return Set(credentials.keys)
    }
    onCredentialsChanged?(ids)
    queue.async { if let app = self.app { self.send(.viewerCredential(deviceId: deviceId, credential: credential), to: app) } }
  }

  /// The computers this device holds a credential from changed; any queue.
  public var onCredentialsChanged: (@Sendable (Set<String>) -> Void)?
  /// How a pairing of this device goes (pair-state from the app, or one that could not start); any queue.
  public var onPairState: (@Sendable (_ deviceId: String, _ sessionId: String, _ stage: String, _ code: String?, _ reason: String?) -> Void)?

  /// LobeHub Remote asks to pair with `deviceId`: the app runs the pairing. Without the app it fails at once.
  public func startPair(deviceId: String) {
    queue.async {
      guard let app = self.app else {
        self.onPairState?(deviceId, "failed:\(deviceId)", "failed", nil, "no_app")
        return
      }
      self.send(.pairStart(deviceId: deviceId), to: app)
    }
  }

  public func cancelPair(sessionId: String) {
    queue.async { if let app = self.app { self.send(.pairCancel(sessionId: sessionId), to: app) } }
  }

  public func takeBackWindows() { queue.async { self.sessions.takeBackWindows() } }

  /// Whether `viewerDeviceId` may stream this Mac: the app asks its user (or knows the viewer);
  /// without the app only a viewer holding a credential the app issued earlier, in a session it
  /// signed with the key it was allowed with, gets in. `onCode`: the app compares the six digits.
  /// `scope`: "simulator" asks about this Mac's Simulators instead, "pair" about a viewer that only
  /// pairs, which needs the app: nobody can compare the digits without it. Cancelling the calling task (its
  /// session ended) answers no and tells the app to close its dialog.
  public func requestConsent(viewerDeviceId: String, viewerName: String, credential: String?,
                             identity: ConsentIdentity = ConsentIdentity(status: "unsigned"), scope: String? = nil,
                             onCode: @escaping @Sendable () -> Void = {}) async -> ConsentResult {
    final class Asked: @unchecked Sendable {
      // Both only on the runtime's queue.
      var id: Int?
      var cancelled = false
    }
    let asked = Asked()
    return await withTaskCancellationHandler {
      await withCheckedContinuation { continuation in
        queue.async {
          guard !asked.cancelled else { return continuation.resume(returning: .init(granted: false, credential: nil)) }
          guard let app = self.app else {
            let known = scope == "pair" ? false
              : scope == "simulator" ? self.knowsSimulators(viewerDeviceId, identity)
              : self.knows(viewerDeviceId, credential, identity)
            continuation.resume(returning: .init(granted: known, credential: nil))
            return
          }
          let id = self.nextRequestId
          self.nextRequestId += 1
          asked.id = id
          self.pending[id] = continuation
          self.pendingViewers[id] = (viewerDeviceId, scope == nil ? credential : nil, identity)
          self.pendingCodes[id] = onCode
          let signs = self.identityLock.withLock { self.identityAppSigns }
          self.send(.consentRequest(requestId: id, viewerDeviceId: viewerDeviceId, viewerName: viewerName, credential: credential,
                                    identity: signs ? identity : nil, scope: scope), to: app)
        }
      }
    } onCancel: {
      queue.async {
        asked.cancelled = true
        guard let id = asked.id, let continuation = self.pending.removeValue(forKey: id) else { return }
        self.pendingViewers[id] = nil
        self.pendingCodes[id] = nil
        continuation.resume(returning: .init(granted: false, credential: nil))
        if let app = self.app { self.send(.consentCancel(requestId: id), to: app) }
      }
    }
  }

  // MARK: - StreamIdentityAuthority (any queue)

  public var ownDeviceId: String? { identityLock.withLock { identityDeviceId } }
  public var signs: Bool { identityLock.withLock { identityAppPresent && identityAppSigns } }
  public var appPresent: Bool { identityLock.withLock { identityAppPresent } }

  public func sign(_ fields: HelperSignFields) async -> StreamIdentity? {
    await withCheckedContinuation { continuation in
      queue.async {
        guard let app = self.app, self.signs else { return continuation.resume(returning: nil) }
        let id = self.nextRequestId
        self.nextRequestId += 1
        self.pendingSigns[id] = continuation
        self.send(.signRequest(requestId: id, fields: fields), to: app)
        self.queue.asyncAfter(deadline: .now() + self.signTimeout) { self.pendingSigns.removeValue(forKey: id)?.resume(returning: nil) }
      }
    }
  }

  public func check(peer: String, key: String?) -> PeerKeyCheck {
    guard let record = identityLock.withLock({ peerRecords[peer] }) else { return key == nil ? .unsigned : .new }
    guard let key else { return .downgrade }
    return record.publicKey == key ? .match : .changed
  }

  public func pin(peer: String, key: String) {
    let pinned = identityLock.withLock { () -> Bool in
      guard peerRecords[peer] == nil else { return false }
      peerRecords[peer] = PeerIdentityRecord(pinnedAt: (Date().timeIntervalSince1970 * 1000).rounded(), publicKey: key, verified: "tofu")
      return true
    }
    guard pinned else { return }
    queue.async { if let app = self.app, self.signs { self.send(.peerIdentity(deviceId: peer, publicKey: key), to: app) } }
  }

  public func trustAgain(peer: String, key: String) {
    identityLock.withLock {
      peerRecords[peer] = PeerIdentityRecord(pinnedAt: (Date().timeIntervalSince1970 * 1000).rounded(), publicKey: key, verified: "code")
    }
    queue.async {
      if let app = self.app, self.signs { self.send(.peerIdentity(deviceId: peer, publicKey: key, verified: "code"), to: app) }
    }
  }

  /// A permission arrived that only a new process gets: the viewers are told to open again, and this
  /// helper exits once nothing else needs it; the app starts the next one.
  public func makeWay() {
    sessions.endAll(reason: "host_restarting")
    queue.async { self.retire() }
  }

  /// Has the app guide the person at this Mac to a permission publishing lacks.
  public func reportPermissionNeeded(_ permission: String) {
    queue.async { if let app = self.app { self.send(.permissionNeeded(permission), to: app) } }
  }

  public func reportLocalNetworkDenied() { queue.async { if let app = self.app { self.send(.localNetworkDenied, to: app) } } }

  // MARK: - On `queue`

  private func accept(_ link: LineLink) {
    links[ObjectIdentifier(link)] = link
    link.onLine = { [weak self, weak link] line in
      guard let self, let link else { return }
      guard let message = try? JSONDecoder().decode(AppToHelper.self, from: line) else { return }
      handle(message, from: link)
    }
    link.onClose = { [weak self, weak link] in
      guard let self, let link else { return }
      links[ObjectIdentifier(link)] = nil
      detach(link)
    }
    link.start()
  }

  private func handle(_ message: AppToHelper, from link: LineLink) {
    if case let .hello(_, version, features) = message {
      send(.welcome(helperVersion: helperVersion, pid: getpid(), protocol: HelperProtocol.version, features: HelperProtocol.features), to: link)
      guard version == HelperProtocol.version else {
        // The app runs other code and starts a matching helper once this one is gone.
        link.close()
        retire()
        return
      }
      if let previous = app, previous !== link { previous.close() }
      app = link
      identityLock.withLock {
        identityAppPresent = true
        identityAppSigns = features?.contains("stream-identity") == true
      }
      graceTimer?.cancel()
      send(.gatewayStatus(ready: ready), to: link)
      send(.publishing(sessions.publishing), to: link)
      indicate()
      return
    }
    guard link === app else { return }
    switch message {
    case .hello: break
    case let .gateway(next): follow(next)
    case let .viewers(next): viewers = next
    case let .viewerCredentials(next):
      // Issued while the app was away: newer than what it kept, and it has yet to hear of them.
      let (unsent, ids) = credentialLock.withLock {
        let unsent = credentials.filter { issuedHere.contains($0.key) && next[$0.key] != $0.value }
        credentials = next.merging(unsent) { _, issued in issued }
        return (unsent, Set(credentials.keys))
      }
      onCredentialsChanged?(ids)
      for (deviceId, credential) in unsent { send(.viewerCredential(deviceId: deviceId, credential: credential), to: link) }
    case let .consentResult(id, granted, credential):
      pendingViewers[id] = nil
      pendingCodes[id] = nil
      pending.removeValue(forKey: id)?.resume(returning: .init(granted: granted, credential: credential))
    case let .consentProgress(id, state): if state == "confirm-code" { pendingCodes[id]?() }
    case let .peerIdentities(next): identityLock.withLock { peerRecords = next }
    case let .signResult(id, identity, _): pendingSigns.removeValue(forKey: id)?.resume(returning: identity)
    case let .endSession(id): sessions.end(sessionId: id)
    case let .openViewer(deviceId, name, relayOnly, udid, retrust): onOpenViewer?(deviceId, name, relayOnly ?? false, udid, retrust ?? false)
    case let .showPermissions(locale): onShowPermissions?(locale)
    case let .consentShow(id, content): onConsentPanel?(.show(requestId: id, content: content))
    case let .consentDismiss(id): onConsentPanel?(.dismiss(requestId: id))
    case let .pairState(deviceId, sessionId, stage, code, reason): onPairState?(deviceId, sessionId, stage, code, reason)
    case .keep: break // The app is restarting; the grace period covers its absence.
    case .stop:
      sessions.endAll(reason: "app_quit")
      ending("app_quit")
      finish()
    case .retire: retire()
    }
  }

  private func retire() {
    retiring = true
    if idle { finish() }
  }

  private func follow(_ next: HelperGatewayConfig?) {
    defer {
      config = next
      identityLock.withLock { identityDeviceId = next?.deviceId }
      onGatewayConfig?(next)
    }
    guard let next else {
      if config != nil { gateway.disconnect() }
      return
    }
    if let current = config, current.deviceId == next.deviceId, current.userId == next.userId, current.gatewayUrl == next.gatewayUrl {
      if current.token != next.token { gateway.updateToken(next.token) }
      return
    }
    if config != nil { gateway.disconnect() }
    gateway.connect(next)
  }

  private func detach(_ link: LineLink) {
    guard link === app else { return }
    app = nil
    onConsentPanel?(.dismissAll)
    identityLock.withLock {
      identityAppPresent = false
      identityAppSigns = false
    }
    // Requests the app never answered fall back to what the helper knows on its own.
    for (id, continuation) in pending {
      let viewer = pendingViewers[id]
      continuation.resume(returning: .init(granted: viewer.map { knows($0.deviceId, $0.credential, $0.identity) } ?? false, credential: nil))
    }
    pending = [:]
    pendingViewers = [:]
    pendingCodes = [:]
    for continuation in pendingSigns.values { continuation.resume(returning: nil) }
    pendingSigns = [:]
    startGrace()
    indicate()
  }

  private func startGrace() {
    graceTimer?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.app == nil else { return }
      self.sessions.endAll(reason: "app_gone")
      self.ending("app_gone")
      self.finish()
    }
    graceTimer = work
    queue.asyncAfter(deadline: .now() + grace, execute: work)
  }

  private func gatewayReady(_ next: Bool) {
    ready = next
    if let app { send(.gatewayStatus(ready: next), to: app) }
  }

  private func indicate() {
    let next = HelperIndicator(appPresent: app != nil, sessions: sessions.publishing)
    guard next != lastIndicator else { return }
    lastIndicator = next
    onIndicator?(next)
  }

  private func sessionsChanged() {
    if let app { send(.publishing(sessions.publishing), to: app) }
    indicate()
    if retiring && idle { finish() }
  }

  /// A viewer the app allowed from now on, presenting its credential in a session it signed with the
  /// key it was allowed with.
  /// A viewer the app allowed this Mac's Simulators from now on, in a session it signed with that key.
  private func knowsSimulators(_ deviceId: String, _ identity: ConsentIdentity) -> Bool {
    guard identity.status == "verified", let key = identity.peerKey,
          let record = identityLock.withLock({ peerRecords[deviceId] }) else { return false }
    return record.publicKey == key && record.simulatorAllowed == true
  }

  private func knows(_ deviceId: String, _ credential: String?, _ identity: ConsentIdentity) -> Bool {
    guard let credential, let viewer = viewers[deviceId], identity.status == "verified",
          let key = viewer.publicKey, key == identity.peerKey else { return false }
    let digest = SHA256.hash(data: Data(credential.utf8)).map { String(format: "%02x", $0) }.joined()
    // Constant-time compare: the hash comes from the app, the credential from the network.
    let expected = Array(viewer.hash.utf8), presented = Array(digest.utf8)
    guard expected.count == presented.count else { return false }
    return zip(expected, presented).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
  }

  private func finish() {
    guard !exited else { return }
    exited = true
    graceTimer?.cancel()
    gateway.disconnect()
    exit(0)
  }

  private func send(_ message: HelperToApp, to link: LineLink) {
    guard let data = try? JSONEncoder().encode(message) else { return }
    link.send(data)
  }
}
