import CoreGraphics
import Foundation

/// Whether someone is using this Mac right now (design "有人在被控端操作时"): hardware input within the
/// last few seconds that is not input this publisher posted for a viewer.
final class LocalActivity: @unchecked Sendable {
  static let window: TimeInterval = 3
  /// How close the newest hardware event must be to a post of ours to be that post.
  static let tolerance: TimeInterval = 0.15

  /// `hidIdle`: seconds since the newest hardware-level input; `sinceOurs`: since each input posted
  /// here lately (posts show up as hardware input, though not every one: the newest hardware event
  /// can be an older post).
  static func isActive(hidIdle: TimeInterval, sinceOurs: [TimeInterval]) -> Bool {
    guard hidIdle < window else { return false }
    return !sinceOurs.contains { abs($0 - hidIdle) < tolerance }
  }

  private let lock = NSLock()
  /// When inputs were posted (uptime ns), newest last, the last `window` seconds' worth.
  private var ours: [UInt64] = []
  private let idle: () -> TimeInterval
  private let clock: () -> UInt64

  init(idle: @escaping () -> TimeInterval = {
    CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: UInt32.max)!)
  }, clock: @escaping () -> UInt64 = { DispatchTime.now().uptimeNanoseconds }) {
    self.idle = idle
    self.clock = clock
  }

  /// Input for a viewer is about to be posted.
  func markOurs() {
    let now = clock()
    lock.withLock {
      ours.append(now)
      let oldest = now - min(now, UInt64(Self.window * 1e9))
      // A burst of moves leaves one mark per few milliseconds: drop what is too old, keep it bounded.
      if ours.count > 512 || (ours.first ?? now) < oldest { ours.removeAll { $0 < oldest } }
      if ours.count > 512 { ours.removeFirst(ours.count - 512) }
    }
  }

  var active: Bool {
    let now = clock()
    let since = lock.withLock { ours.map { Double(now - $0) / 1e9 } }
    return Self.isActive(hidIdle: idle(), sinceOurs: since)
  }
}
