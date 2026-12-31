import CoreGraphics
import Foundation
import MacMediaFacade

/// Follows the apps a viewer streams windows of (design "窗口跟踪和 App 跟随"): accessibility says when
/// something changed (moved, created, retitled …), the window server's list says what; a once-a-second
/// look covers what accessibility misses or cannot see (a locked screen). New windows of a followed
/// app are reported, with the streamed window they belong to when they sit above the normal layer
/// (menus, popovers, panels). Runs on the publisher's queue.
final class WindowTracker: @unchecked Sendable {
  struct Seen: Equatable {
    var id: UInt32
    var pid: pid_t
    var layer: Int
    var frame: CGRect
  }

  enum Event: Equatable {
    /// `parent`: the streamed window it belongs to.
    case opened(Seen, parent: UInt32?)
    case closed(UInt32)
  }

  /// What changed between two looks at the followed apps' windows (`current` front to back).
  /// Windows already streamed are not news; a window above the normal layer belongs to the streamed
  /// window of its app it overlaps most, or is just beside (a submenu, a tooltip); a panel far from all
  /// of them to the app's frontmost streamed window. A menu far from all of them (one of the menu bar,
  /// while the app's windows are on the virtual display) is not news: the desktop's picture has it,
  /// and a popped-out app has its menu bar here.
  /// `buttons`: where streamed windows' traffic lights are (global points); the screen-sharing badge
  /// macOS puts over them is a small window of the app there, and is not news.
  static func diff(previous: [UInt32: Seen], current: [Seen], streamed: [UInt32: CGRect], buttons: [UInt32: CGRect] = [:]) -> [Event] {
    var events: [Event] = []
    let now = Set(current.map(\.id))
    for id in previous.keys.sorted() where !now.contains(id) { events.append(.closed(id)) }
    for window in current where previous[window.id] == nil && streamed[window.id] == nil {
      if isSharingBadge(window, in: current, buttons: buttons) { continue }
      if window.layer == 0 {
        events.append(.opened(window, parent: host(of: window, in: current, streamed: streamed)))
      } else if let parent = parent(of: window, in: current, streamed: streamed) {
        events.append(.opened(window, parent: parent))
      }
    }
    return events
  }

  static func parent(of window: Seen, in current: [Seen], streamed: [UInt32: CGRect]) -> UInt32? {
    let siblings = current.filter { $0.pid == window.pid && streamed[$0.id] != nil }
    let overlapping = siblings.map { ($0.id, area(window.frame.intersection(streamed[$0.id]!))) }.filter { $0.1 > 0 }
    if let best = overlapping.max(by: { $0.1 < $1.1 }) { return best.0 }
    if let beside = siblings.first(where: { window.frame.intersects(streamed[$0.id]!.insetBy(dx: -besideMargin, dy: -besideMargin)) }) {
      return beside.id
    }
    // A panel goes with the app's frontmost window; a menu or tooltip far from all of them does not.
    return window.layer < popUpLayer ? siblings.first?.id : nil
  }

  /// CGWindowLevelForKey(.popUpMenuWindow): menus, and tooltips above them.
  static let popUpLayer = 101

  /// How far from a streamed window a submenu or tooltip of it may open.
  static let besideMargin: CGFloat = 16

  /// The part of a menu's window that is the menu: macOS 27 draws a menu in a window larger all
  /// round, room for its shadow, and keeps the menu itself as a window of the same app and layer,
  /// off screen, as far from each side. nil when there is none (most windows).
  static func content(of window: Seen, among all: [Seen]) -> CGRect? {
    all.first { other in
      guard other.id != window.id, other.pid == window.pid, other.layer == window.layer,
            window.frame.contains(other.frame) else { return false }
      let left = other.frame.minX - window.frame.minX, right = window.frame.maxX - other.frame.maxX
      let top = other.frame.minY - window.frame.minY, bottom = window.frame.maxY - other.frame.maxY
      return left >= 8 && [right, top, bottom].allSatisfy { abs($0 - left) <= 1 }
    }?.frame
  }

  /// Every window of `pid`, on screen or not, as the window server lists them.
  static func allWindows(of pid: pid_t) -> [Seen] {
    let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.compactMap { info in
      guard (info[kCGWindowOwnerPID as String] as? Int).map(pid_t.init) == pid,
            let id = info[kCGWindowNumber as String] as? Int, let layer = info[kCGWindowLayer as String] as? Int,
            let bounds = info[kCGWindowBounds as String] as? NSDictionary,
            let frame = CGRect(dictionaryRepresentation: bounds) else { return nil }
      return Seen(id: UInt32(id), pid: pid, layer: layer, frame: frame)
    }
  }

  /// A normal-layer window entirely inside a streamed window of its app is attached to it (a badge,
  /// a toolbar overlay); a new document window is offset from the others, not inside one.
  static func host(of window: Seen, in current: [Seen], streamed: [UInt32: CGRect]) -> UInt32? {
    current.first { $0.pid == window.pid && $0.id != window.id && streamed[$0.id]?.contains(window.frame) == true }?.id
  }

  static func isSharingBadge(_ window: Seen, in current: [Seen], buttons: [UInt32: CGRect]) -> Bool {
    guard window.layer == 0, window.frame.height <= 40 else { return false }
    return current.contains { other in
      guard other.pid == window.pid, let group = buttons[other.id], !group.isEmpty else { return false }
      return window.frame.intersects(group) && area(window.frame) <= area(group) * 4
    }
  }

  private static func area(_ rect: CGRect) -> CGFloat { rect.isNull ? 0 : rect.width * rect.height }

  // MARK: -

  private let queue: DispatchQueue
  private let onEvent: (Event) -> Void
  /// The streamed windows and their frames, asked for at each look.
  private let streamed: () -> [UInt32: CGRect]
  /// Where the streamed windows' traffic lights are, global points.
  var buttons: () -> [UInt32: CGRect] = { [:] }
  private var pids: Set<pid_t> = []
  private var observers: [pid_t: LHWindowObserver] = [:]
  private var known: [UInt32: Seen] = [:]
  private var timer: DispatchSourceTimer?
  private var lookPending = false

  /// How long after an accessibility notice the next look waits, gathering a burst into one.
  static let settle: DispatchTimeInterval = .milliseconds(30)

  init(queue: DispatchQueue, streamed: @escaping () -> [UInt32: CGRect], onEvent: @escaping (Event) -> Void) {
    self.queue = queue
    self.streamed = streamed
    self.onEvent = onEvent
  }

  /// Follows these processes; what is on screen now is where news starts from.
  func follow(_ next: Set<pid_t>) {
    guard next != pids else { return }
    for pid in pids.subtracting(next) { observers.removeValue(forKey: pid)?.stop() }
    for pid in next.subtracting(pids) {
      observers[pid] = LHWindowObserver(pid: pid) { [weak self] in self?.queue.async { self?.soon() } }
    }
    let added = next.subtracting(pids)
    pids = next
    for window in look() where added.contains(window.pid) { known[window.id] = window }
    known = known.filter { next.contains($0.value.pid) }
    if pids.isEmpty {
      timer?.cancel()
      timer = nil
    } else if timer == nil {
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now() + 1, repeating: 1)
      timer.setEventHandler { [weak self] in self?.check() }
      self.timer = timer
      timer.resume()
    }
  }

  func stop() { follow([]) }

  private func soon() {
    guard !lookPending else { return }
    lookPending = true
    queue.asyncAfter(deadline: .now() + Self.settle) { [weak self] in
      self?.lookPending = false
      self?.check()
    }
  }

  private func look() -> [Seen] {
    guard !pids.isEmpty else { return [] }
    return LHWindows.windows(ofProcesses: pids.map { NSNumber(value: $0) }).map {
      Seen(id: $0.windowId, pid: $0.pid, layer: $0.layer, frame: $0.frame)
    }
  }

  private func check() {
    let current = look()
    let events = Self.diff(previous: known, current: current, streamed: streamed(), buttons: buttons())
    known = Dictionary(current.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    events.forEach(onEvent)
  }
}
