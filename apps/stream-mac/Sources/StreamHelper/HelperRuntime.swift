import CryptoKit
import Foundation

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
public final class HelperRuntime: @unchecked Sendable {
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
  private var pending: [Int: CheckedContinuation<ConsentResult, Never>] = [:]
  private var pendingViewers: [Int: (deviceId: String, credential: String?)] = [:]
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
  public var onOpenViewer: (@Sendable (_ deviceId: String, _ name: String, _ relayOnly: Bool, _ udid: String?) -> Void)?
  /// The sign-in the app handed over changed (a new token included); nil when signed out.
  public var onGatewayConfig: (@Sendable (HelperGatewayConfig?) -> Void)?

  public init(socketPath: String, helperVersion: String, gateway: GatewayConnector, sessions: SessionHost,
              graceAfterAppLeaves: TimeInterval = 120, peers: PeerCheck = .anyone,
              ending: @escaping @Sendable (String) -> Void = { _ in }, exit: @escaping @Sendable (Int32) -> Void) {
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
    credentialLock.withLock { credentials[deviceId] = credential }
    queue.async { if let app = self.app { self.send(.viewerCredential(deviceId: deviceId, credential: credential), to: app) } }
  }

  public func takeBackWindows() { queue.async { self.sessions.takeBackWindows() } }

  /// Whether `viewerDeviceId` may stream this Mac: the app asks its user (or knows the viewer);
  /// without the app only a viewer holding a credential the app issued earlier gets in.
  public func requestConsent(viewerDeviceId: String, viewerName: String, credential: String?) async -> ConsentResult {
    await withCheckedContinuation { continuation in
      queue.async {
        guard let app = self.app else {
          continuation.resume(returning: .init(granted: self.knows(viewerDeviceId, credential), credential: nil))
          return
        }
        let id = self.nextRequestId
        self.nextRequestId += 1
        self.pending[id] = continuation
        self.pendingViewers[id] = (viewerDeviceId, credential)
        self.send(.consentRequest(requestId: id, viewerDeviceId: viewerDeviceId, viewerName: viewerName, credential: credential), to: app)
      }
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
    if case let .hello(_, version) = message {
      send(.welcome(helperVersion: helperVersion, pid: getpid(), protocol: HelperProtocol.version), to: link)
      guard version == HelperProtocol.version else {
        // The app runs other code and starts a matching helper once this one is gone.
        link.close()
        retire()
        return
      }
      if let previous = app, previous !== link { previous.close() }
      app = link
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
      let unsent = credentialLock.withLock {
        let unsent = credentials.filter { next[$0.key] != $0.value }
        credentials = next.merging(unsent) { _, issued in issued }
        return unsent
      }
      for (deviceId, credential) in unsent { send(.viewerCredential(deviceId: deviceId, credential: credential), to: link) }
    case let .consentResult(id, granted, credential):
      pendingViewers[id] = nil
      pending.removeValue(forKey: id)?.resume(returning: .init(granted: granted, credential: credential))
    case let .endSession(id): sessions.end(sessionId: id)
    case let .openViewer(deviceId, name, relayOnly, udid): onOpenViewer?(deviceId, name, relayOnly ?? false, udid)
    case let .showPermissions(locale): onShowPermissions?(locale)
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
    // Requests the app never answered fall back to what the helper knows on its own.
    for (id, continuation) in pending {
      let viewer = pendingViewers[id]
      continuation.resume(returning: .init(granted: viewer.map { knows($0.deviceId, $0.credential) } ?? false, credential: nil))
    }
    pending = [:]
    pendingViewers = [:]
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

  private func knows(_ deviceId: String, _ credential: String?) -> Bool {
    guard let credential, let viewer = viewers[deviceId] else { return false }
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
