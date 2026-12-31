import Foundation

/// When a viewer window opens the session again by itself: the other Mac's helper made way for a
/// new one (a permission it got needs a new process), and for a short while after that, while the
/// new helper comes online.
struct Reopen {
  static let window: TimeInterval = 30
  static let delay: TimeInterval = 1.5
  /// While a PC asks its user to turn remote control on: each time it says it still asks, the viewer
  /// waits this much longer, opening again every `askingDelay`.
  static let asking: TimeInterval = 30
  static let askingDelay: TimeInterval = 2
  /// Ends seen while the new helper (or a PC's just started remote control service) is not up yet.
  static let whileComingBack: Set<String> = ["target_offline", "connect_timeout", "connection_failed", "peer_closed",
                                             "remote_control_unreachable"]

  static func delay(after reason: String?) -> TimeInterval { reason == "remote_control_asking" ? askingDelay : delay }

  private(set) var until: Date?

  /// Whether to open again after the session ended for `reason` at `now`.
  mutating func shouldReopen(after reason: String?, now: Date = Date()) -> Bool {
    if reason == "host_restarting" {
      until = now.addingTimeInterval(Self.window)
      return true
    }
    if reason == "remote_control_asking" {
      until = now.addingTimeInterval(Self.asking)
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
