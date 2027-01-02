import Foundation
import StreamLink

/// Keeps LobeHub Remote's home pages told which computers the person has: read from the server
/// with the helper's sign-in when a page subscribes, every `interval` while one is open, and on
/// every new sign-in. A failed read keeps the list already shown. LobeHub hands its sign-in over
/// only once its own connection is up, and drops it for a moment when that reconnects: the pages
/// hear "signed out" only when no sign-in came for `signInGrace`.
public final class HomeFeed: @unchecked Sendable {
  public typealias Fetch = @Sendable (URLRequest, @escaping @Sendable (Data?) -> Void) -> Void
  public typealias Send = @Sendable (ViewerLinkMessage) -> Void

  public let queue = DispatchQueue(label: "lobehub.stream.helper.home")
  private let fetch: Fetch
  private let interval: TimeInterval
  private let signInGrace: TimeInterval
  private var config: HelperGatewayConfig?
  /// Whether the sign-in is known: one came, or none came within the grace.
  private var known = false
  private var subscribers: [ObjectIdentifier: Send] = [:]
  private var devices: [HomeDevice]?
  private var timer: DispatchSourceTimer?
  private var grace: DispatchWorkItem?
  /// Answers of reads started before the sign-in changed are dropped.
  private var generation = 0
  /// The computers this device holds a credential from (it paired with them).
  private var paired: Set<String> = []

  public init(interval: TimeInterval = 30, signInGrace: TimeInterval = 8, fetch: @escaping Fetch = HomeFeed.urlSession) {
    self.interval = interval
    self.signInGrace = signInGrace
    self.fetch = fetch
    queue.async { self.startGrace() }
  }

  public static let urlSession: Fetch = { request, done in
    URLSession.shared.dataTask(with: request) { data, response, _ in
      let ok = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false
      done(ok ? data : nil)
    }.resume()
  }

  public var hasSubscribers: Bool { queue.sync { !subscribers.isEmpty } }

  public func subscribe(_ key: ObjectIdentifier, send: @escaping Send) {
    queue.async {
      self.subscribers[key] = send
      if self.known && (self.config == nil || self.devices != nil) { send(self.message()) }
      self.read()
      self.schedule()
    }
  }

  public func unsubscribe(_ key: ObjectIdentifier) {
    queue.async {
      guard self.subscribers.removeValue(forKey: key) != nil else { return }
      self.schedule()
    }
  }

  public func setConfig(_ next: HelperGatewayConfig?) {
    queue.async {
      guard let next else {
        // Signed out, or LobeHub's connection is reconnecting: wait before telling.
        if self.config != nil || !self.known { self.startGrace() }
        return
      }
      self.grace?.cancel()
      self.grace = nil
      self.known = true
      let changed = next.userId != self.config?.userId || next.serverUrl != self.config?.serverUrl
      self.config = next
      if changed {
        self.generation += 1
        self.devices = nil
      }
      // A new account, or a new token while nothing could be read yet.
      if changed || self.devices == nil { self.read() }
    }
  }

  /// The computers this device holds a credential from changed (a pairing, a revoke seen): the pages
  /// hear it at once.
  public func setPaired(_ ids: Set<String>) {
    queue.async {
      guard ids != self.paired else { return }
      self.paired = ids
      if self.devices != nil { self.broadcast() }
    }
  }

  /// How a pairing of this device goes, for the pages' pair sheet.
  public func pairState(deviceId: String, sessionId: String, stage: String, code: String?, reason: String?) {
    queue.async {
      let message = ViewerLinkMessage(type: "pair-state", deviceId: deviceId, state: stage, reason: reason, sessionId: sessionId,
                                      pairingCode: code)
      for send in self.subscribers.values { send(message) }
    }
  }

  /// Reads the list again now (the timer, a page that asks).
  public func refresh() { queue.async { self.read() } }

  // MARK: - On `queue`

  private func startGrace() {
    grace?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.grace = nil
      self.known = true
      guard self.config != nil || self.devices != nil || !self.subscribers.isEmpty else { return }
      self.config = nil
      self.devices = nil
      self.generation += 1
      self.broadcast()
    }
    grace = work
    queue.asyncAfter(deadline: .now() + signInGrace, execute: work)
  }

  private func read() {
    guard !subscribers.isEmpty, let config, let request = HomeDevices.request(config) else { return }
    let generation = generation
    fetch(request) { [weak self] data in
      guard let self else { return }
      self.queue.async {
        guard generation == self.generation, let config = self.config else { return }
        if let list = data.flatMap({ HomeDevices.parse($0, selfId: config.deviceId) }) {
          self.devices = list
          self.broadcast()
        } else if self.devices == nil {
          self.broadcast(reason: "unavailable")
        }
      }
    }
  }

  private func message(reason: String? = nil) -> ViewerLinkMessage {
    let shown = devices?.map { device in
      var device = device
      device.paired = paired.contains(device.id)
      return device
    }
    return ViewerLinkMessage(type: "devices", reason: reason, devices: config == nil ? [] : shown, signedIn: config != nil)
  }

  private func broadcast(reason: String? = nil) {
    let message = message(reason: reason)
    for send in subscribers.values { send(message) }
  }

  private func schedule() {
    if subscribers.isEmpty {
      timer?.cancel()
      timer = nil
      return
    }
    guard timer == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + interval, repeating: interval)
    timer.setEventHandler { [weak self] in self?.read() }
    timer.resume()
    self.timer = timer
  }
}
