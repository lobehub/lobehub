import Foundation
import StreamLink

/// Keeps LobeHub Remote's home pages told which computers the person has: read from the server
/// with the helper's sign-in when a page subscribes, every `interval` while one is open, and on
/// every new sign-in. A failed read keeps the list already shown.
public final class HomeFeed: @unchecked Sendable {
  public typealias Fetch = @Sendable (URLRequest, @escaping @Sendable (Data?) -> Void) -> Void
  public typealias Send = @Sendable (ViewerLinkMessage) -> Void

  public let queue = DispatchQueue(label: "lobehub.stream.helper.home")
  private let fetch: Fetch
  private let interval: TimeInterval
  private var config: HelperGatewayConfig?
  private var subscribers: [ObjectIdentifier: Send] = [:]
  private var devices: [HomeDevice]?
  private var timer: DispatchSourceTimer?
  /// Answers of reads started before the sign-in changed are dropped.
  private var generation = 0

  public init(interval: TimeInterval = 30, fetch: @escaping Fetch = HomeFeed.urlSession) {
    self.interval = interval
    self.fetch = fetch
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
      if self.config == nil || self.devices != nil { send(self.message()) }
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
      let changed = next?.userId != self.config?.userId || next?.serverUrl != self.config?.serverUrl
      self.config = next
      guard changed || next == nil else { return }
      self.generation += 1
      self.devices = nil
      if next == nil { self.broadcast() }
      self.read()
    }
  }

  /// Reads the list again now (the timer, a page that asks).
  public func refresh() { queue.async { self.read() } }

  // MARK: - On `queue`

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
    ViewerLinkMessage(type: "devices", reason: reason, devices: config == nil ? [] : devices, signedIn: config != nil)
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
