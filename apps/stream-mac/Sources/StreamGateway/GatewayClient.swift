import Foundation

/// The streaming helper's own Device Gateway connection (channel `stream-host`), mirroring the
/// TypeScript GatewayClient for the part streaming needs: auth as the first message, heartbeats with
/// a forced reconnect after missed acks, a deadline for getting authenticated, exponential backoff,
/// and staying down when another client takes over the same connection id.
public final class GatewayClient: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  public struct Config: Sendable {
    public var gatewayURL: String
    public var token: String
    public var tokenType: String?
    public var deviceId: String
    public var connectionId: String
    public var channel: String?
    public var userId: String?
    public var workspaceId: String?
    public var platform: String
    public var hostname: String
    public var clientVersion: String?
    public var capabilities: Capabilities?

    public init(gatewayURL: String, token: String, tokenType: String? = "jwt", deviceId: String, connectionId: String,
                channel: String? = "stream-host", userId: String? = nil, workspaceId: String? = nil,
                platform: String = "darwin", hostname: String = ProcessInfo.processInfo.hostName,
                clientVersion: String? = nil, capabilities: Capabilities? = nil) {
      self.gatewayURL = gatewayURL; self.token = token; self.tokenType = tokenType; self.deviceId = deviceId
      self.connectionId = connectionId; self.channel = channel; self.userId = userId; self.workspaceId = workspaceId
      self.platform = platform; self.hostname = hostname; self.clientVersion = clientVersion; self.capabilities = capabilities
    }
  }

  public struct Timing: Sendable {
    public var heartbeatInterval: TimeInterval
    public var maxMissedHeartbeats: Int
    public var connectTimeout: TimeInterval
    public var initialReconnectDelay: TimeInterval
    public var maxReconnectDelay: TimeInterval
    /// The TypeScript client's values.
    public static let standard = Timing(heartbeatInterval: 30, maxMissedHeartbeats: 3, connectTimeout: 15,
                                        initialReconnectDelay: 1, maxReconnectDelay: 30)
    public init(heartbeatInterval: TimeInterval, maxMissedHeartbeats: Int, connectTimeout: TimeInterval,
                initialReconnectDelay: TimeInterval, maxReconnectDelay: TimeInterval) {
      self.heartbeatInterval = heartbeatInterval; self.maxMissedHeartbeats = maxMissedHeartbeats
      self.connectTimeout = connectTimeout; self.initialReconnectDelay = initialReconnectDelay
      self.maxReconnectDelay = maxReconnectDelay
    }
  }

  public enum Status: String, Sendable { case disconnected, connecting, authenticating, connected, reconnecting }

  /// Close reason the gateway sends when a newer socket with the same connection id takes over.
  static let replacedReason = "Replaced by new connection"

  public var onStatus: (@Sendable (Status) -> Void)?
  public var onStreamSignal: (@Sendable (StreamSignalDelivery) -> Void)?
  /// Another process holding this connection id took over; reconnecting would knock it off in turn.
  public var onReplaced: (@Sendable () -> Void)?
  public var onAuthFailed: (@Sendable (String) -> Void)?
  /// The token ran out while connected: hand a fresh one to updateToken.
  public var onAuthExpired: (@Sendable () -> Void)?

  private let queue = DispatchQueue(label: "lobehub.stream.gateway")
  private var config: Config
  private let timing: Timing
  private lazy var session: URLSession = {
    let operations = OperationQueue()
    operations.underlyingQueue = queue
    operations.maxConcurrentOperationCount = 1
    return URLSession(configuration: .default, delegate: self, delegateQueue: operations)
  }()
  private var task: URLSessionWebSocketTask?
  /// Bumped for every socket, so callbacks of an abandoned one are ignored.
  private var generation = 0
  private var closedGeneration = -1
  private var intentional = false
  /// Down because the gateway refused the token: a refreshed one reconnects.
  private var refusedAuth = false
  private var reconnectDelay: TimeInterval
  private var missedHeartbeats = 0
  private var heartbeat: DispatchSourceTimer?
  private var watchdog: DispatchWorkItem?
  private var reconnect: DispatchWorkItem?
  private(set) public var status: Status = .disconnected

  public init(config: Config, timing: Timing = .standard) {
    self.config = config
    self.timing = timing
    reconnectDelay = timing.initialReconnectDelay
  }

  public func connect() {
    queue.async {
      self.refusedAuth = false
      self.intentional = false
      self.reconnectDelay = self.timing.initialReconnectDelay
      self.open()
    }
  }

  public func disconnect() {
    queue.async {
      self.refusedAuth = false
      self.intentional = true
      self.teardown()
      self.task?.cancel(with: .normalClosure, reason: nil)
      self.task = nil
      self.generation += 1
      self.setStatus(.disconnected)
    }
  }

  /// Used from the next auth on; LobeHub pushes a refreshed token here. A connection the gateway
  /// turned away (an expired or revoked token) comes back with it; one the caller closed does not.
  public func updateToken(_ token: String) {
    queue.async {
      self.config.token = token
      guard self.refusedAuth else { return }
      self.refusedAuth = false
      self.intentional = false
      self.reconnectDelay = self.timing.initialReconnectDelay
      self.open()
    }
  }

  /// Opens a fresh socket now (the Mac woke or its network came back): the old one may be dead
  /// without knowing it for the missed heartbeats, and what is sent on it meanwhile is lost.
  /// A connection the caller closed or the gateway turned away stays down.
  public func reconnectNow() {
    queue.async {
      guard !self.intentional, !self.refusedAuth, self.task != nil || self.reconnect != nil else { return }
      self.reconnectDelay = self.timing.initialReconnectDelay
      self.open()
    }
  }

  public func sendStreamSignal(_ signal: StreamSignal) { queue.async { self.send(.streamSignal(signal)) } }

  // MARK: - Socket lifecycle (all on `queue`)

  private func open() {
    teardown()
    task?.cancel(with: .goingAway, reason: nil)
    generation += 1
    let query = GatewayEndpoint.Query(
      connectionId: config.connectionId, deviceId: config.deviceId, hostname: config.hostname, platform: config.platform,
      channel: config.channel, clientVersion: config.clientVersion, userId: config.userId, workspaceId: config.workspaceId)
    guard let url = GatewayEndpoint.webSocketURL(base: config.gatewayURL, query: query) else {
      setStatus(.disconnected)
      return
    }
    setStatus(.connecting)
    let task = session.webSocketTask(with: url)
    self.task = task
    task.resume()
    receive(task, generation)
    let gen = generation
    let watchdog = DispatchWorkItem { [weak self] in
      guard let self, gen == self.generation, self.status != .connected else { return }
      self.forceReconnect()
    }
    self.watchdog = watchdog
    queue.asyncAfter(deadline: .now() + timing.connectTimeout, execute: watchdog)
  }

  private func receive(_ task: URLSessionWebSocketTask, _ gen: Int) {
    task.receive { [weak self] result in
      guard let self else { return }
      self.queue.async {
        guard gen == self.generation else { return }
        switch result {
        case let .success(.string(text)): self.handle(Data(text.utf8)); self.receive(task, gen)
        case let .success(.data(data)): self.handle(data); self.receive(task, gen)
        case .success: self.receive(task, gen)
        case .failure: self.closed(gen, reason: task.closeReason.flatMap { String(data: $0, encoding: .utf8) })
        }
      }
    }
  }

  public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    guard webSocketTask === task else { return }
    setStatus(.authenticating)
    send(.auth(.init(capabilities: config.capabilities, clientVersion: config.clientVersion, token: config.token,
                     tokenType: config.tokenType)))
  }

  public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                         didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    guard webSocketTask === task else { return }
    closed(generation, reason: reason.flatMap { String(data: $0, encoding: .utf8) })
  }

  public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard task === self.task else { return }
    closed(generation, reason: self.task?.closeReason.flatMap { String(data: $0, encoding: .utf8) })
  }

  private func handle(_ data: Data) {
    switch GatewayIncoming.parse(data) {
    case .authSuccess:
      watchdog?.cancel()
      reconnectDelay = timing.initialReconnectDelay
      setStatus(.connected)
      startHeartbeat()
    case let .authFailed(reason):
      onAuthFailed?(reason)
      intentional = true
      refusedAuth = true
      teardown()
      task?.cancel(with: .normalClosure, reason: nil)
      task = nil
      generation += 1
      setStatus(.disconnected)
    case .authExpired: onAuthExpired?()
    case .heartbeatAck: missedHeartbeats = 0
    case let .streamSignal(delivery): onStreamSignal?(delivery)
    case .other, nil: break
    }
  }

  private func closed(_ gen: Int, reason: String?) {
    guard gen == generation, closedGeneration != gen else { return }
    closedGeneration = gen
    teardown()
    task = nil
    if intentional {
      setStatus(.disconnected)
    } else if reason == Self.replacedReason {
      setStatus(.disconnected)
      onReplaced?()
    } else {
      setStatus(.reconnecting)
      scheduleReconnect()
    }
  }

  private func startHeartbeat() {
    heartbeat?.cancel()
    missedHeartbeats = 0
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + timing.heartbeatInterval, repeating: timing.heartbeatInterval)
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      missedHeartbeats += 1
      if missedHeartbeats > timing.maxMissedHeartbeats {
        forceReconnect()
      } else {
        send(.heartbeat)
      }
    }
    heartbeat = timer
    timer.resume()
  }

  /// Abandons the current socket and drives the retry ourselves.
  private func forceReconnect() {
    teardown()
    task?.cancel(with: .goingAway, reason: nil)
    task = nil
    generation += 1
    setStatus(.reconnecting)
    scheduleReconnect()
  }

  private func scheduleReconnect() {
    reconnect?.cancel()
    let delay = reconnectDelay
    reconnectDelay = min(reconnectDelay * 2, timing.maxReconnectDelay)
    let work = DispatchWorkItem { [weak self] in
      guard let self, !self.intentional else { return }
      self.open()
    }
    reconnect = work
    queue.asyncAfter(deadline: .now() + delay, execute: work)
  }

  private func teardown() {
    heartbeat?.cancel()
    heartbeat = nil
    watchdog?.cancel()
    watchdog = nil
    reconnect?.cancel()
    reconnect = nil
  }

  private func send(_ message: GatewayOutgoing) {
    guard let task, let data = try? JSONEncoder().encode(message), let text = String(data: data, encoding: .utf8) else { return }
    task.send(.string(text)) { _ in }
  }

  private func setStatus(_ next: Status) {
    guard next != status else { return }
    status = next
    onStatus?(next)
  }
}
