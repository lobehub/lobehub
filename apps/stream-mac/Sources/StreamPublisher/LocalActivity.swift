import CoreGraphics
import Foundation

/// Whether someone is using this Mac right now (design "有人在被控端操作时"): hardware input within the
/// last few seconds that is not input this publisher posted for a viewer.
final class LocalActivity: @unchecked Sendable {
  static let window: TimeInterval = 3

  /// `hidIdle`: seconds since the newest hardware-level input; `sinceOurs`: since the newest input
  /// posted here (that shows up as hardware input too).
  static func isActive(hidIdle: TimeInterval, sinceOurs: TimeInterval?) -> Bool {
    guard hidIdle < window else { return false }
    if let sinceOurs, abs(sinceOurs - hidIdle) < 0.15 { return false }
    return true
  }

  private let lock = NSLock()
  private var lastOurs: UInt64?
  private let idle: () -> TimeInterval

  init(idle: @escaping () -> TimeInterval = {
    CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: UInt32.max)!)
  }) {
    self.idle = idle
  }

  /// Input for a viewer is about to be posted.
  func markOurs() { lock.withLock { lastOurs = DispatchTime.now().uptimeNanoseconds } }

  var active: Bool {
    let since = lock.withLock { lastOurs.map { Double(DispatchTime.now().uptimeNanoseconds - $0) / 1e9 } }
    return Self.isActive(hidIdle: idle(), sinceOurs: since)
  }
}
