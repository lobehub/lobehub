import Foundation

/// When a viewer window opens the session again by itself: the other Mac's helper made way for a
/// new one (a permission it got needs a new process), and for a short while after that, while the
/// new helper comes online.
struct Reopen {
  static let window: TimeInterval = 30
  static let delay: TimeInterval = 1.5
  /// Ends seen while the new helper is not up yet.
  static let whileComingBack: Set<String> = ["target_offline", "connect_timeout", "connection_failed", "peer_closed"]

  private(set) var until: Date?

  /// Whether to open again after the session ended for `reason` at `now`.
  mutating func shouldReopen(after reason: String?, now: Date = Date()) -> Bool {
    if reason == "host_restarting" {
      until = now.addingTimeInterval(Self.window)
      return true
    }
    guard let until, now < until, let reason, Self.whileComingBack.contains(reason) else {
      until = nil
      return false
    }
    return true
  }

  /// A picture arrived: the next end is an end again.
  mutating func connected() { until = nil }
}
