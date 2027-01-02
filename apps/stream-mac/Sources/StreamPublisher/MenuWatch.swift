import AppKit
import StreamProtocol

/// Keeps a proxy app's menu bar current (design "代理 app"): read when the proxy asks (it connected,
/// or came to the front), then every couple of seconds while that app is in front here, and sent
/// only when it changed. The viewer then never has to ask while one of its menus is open.
final class MenuWatch: @unchecked Sendable {
  typealias Item = ControlMessage.MenuItem
  private let read: @Sendable (String) -> [Item]?
  private let isFront: @Sendable (String) -> Bool
  private let send: (ControlMessage.AppMenu) -> Void
  /// Where a read runs (off the publisher's queue: a large menu bar takes a moment) and where its
  /// result comes back.
  private let run: (@escaping @Sendable () -> Void) -> Void
  private let deliver: (@escaping @Sendable () -> Void) -> Void
  private var last: [String: [Item]] = [:]
  private var reading: Set<String> = []
  private var timer: DispatchSourceTimer?

  static let interval: DispatchTimeInterval = .seconds(2)

  init(read: @escaping @Sendable (String) -> [Item]?, isFront: @escaping @Sendable (String) -> Bool,
       send: @escaping (ControlMessage.AppMenu) -> Void,
       run: @escaping (@escaping @Sendable () -> Void) -> Void,
       deliver: @escaping (@escaping @Sendable () -> Void) -> Void) {
    self.read = read
    self.isFront = isFront
    self.send = send
    self.run = run
    self.deliver = deliver
  }

  /// On the publisher's `queue`: AX reads off it, the timer on it.
  convenience init(queue: DispatchQueue, send: @escaping (ControlMessage.AppMenu) -> Void) {
    self.init(read: { AppMenus.read(bundleId: $0) },
              isFront: { NSWorkspace.shared.frontmostApplication?.bundleIdentifier == $0 },
              send: send, run: { DispatchQueue.global(qos: .userInitiated).async(execute: $0) }, deliver: { queue.async(execute: $0) })
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + Self.interval, repeating: Self.interval)
    timer.setEventHandler { [weak self] in self?.look() }
    timer.resume()
    self.timer = timer
  }

  /// The proxy of `bundleId` asks: its menus now, and kept current from then on.
  func ask(_ bundleId: String) { refresh(bundleId, always: true) }

  /// Reads the watched apps that are in front again; sends what changed.
  func look() {
    for bundleId in last.keys where isFront(bundleId) { refresh(bundleId, always: false) }
  }

  func stop() {
    timer?.cancel()
    timer = nil
    last = [:]
  }

  private func refresh(_ bundleId: String, always: Bool) {
    guard !reading.contains(bundleId) else { return }
    reading.insert(bundleId)
    let read = read
    run { [weak self] in
      let menus = read(bundleId)
      self?.deliver { [weak self] in
        guard let self else { return }
        self.reading.remove(bundleId)
        guard let menus, always || self.last[bundleId] != nil else { return }
        let changed = self.last[bundleId] != menus
        self.last[bundleId] = menus
        if always || changed { self.send(.init(bundleId: bundleId, menus: menus)) }
      }
    }
  }
}
