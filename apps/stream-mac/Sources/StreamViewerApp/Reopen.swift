import Foundation

/// When a viewer window opens the session again by itself: the other Mac's helper made way for a
/// new one (a permission it got needs a new process), and for a short while after that, while the
/// new helper comes online; and after a session that showed its picture dropped (this Mac slept or
/// lost its network, the route broke), a number of times, waiting longer each time.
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

  /// Ends of a session that was showing its picture that are worth opening it again for.
  static let drops: Set<String> = ["connection_lost", "connection_failed", "connect_timeout"]
  /// Ends of the tries after a drop that keep them going: the network or the gateway not back yet,
  /// the other Mac waking up as well.
  static let stillAway: Set<String> = drops.union(["target_offline", "peer_closed", "remote_control_unreachable"])
  /// The waits before each try after a drop; the last one repeats.
  static let backoff: [TimeInterval] = [1, 2, 4, 8, 15]
  static let attemptsAfterDrop = 10
  /// Ends the card's Reconnect cannot help with: this app's link to the helper is gone, the account
  /// is signed out, or the card already has what to do instead.
  static let notReconnectable: Set<String> = ["helper_gone", "signed_out", "replaced", "viewer_closed", "consent_denied",
                                               "local_network_denied", "peer_local_network_denied"]

  static func offersReconnect(after reason: String?) -> Bool { !notReconnectable.contains(reason ?? "") }

  private(set) var until: Date?
  /// Tries since the picture dropped; 0 when not recovering from a drop.
  private(set) var attempts = 0
  /// The picture has shown since the session last opened.
  private var live = false

  var isReopening: Bool { until != nil || attempts > 0 }

  /// How long to wait before opening again after the end `shouldReopen` just took.
  func delay(after reason: String?) -> TimeInterval {
    if reason == "remote_control_asking" { return Self.askingDelay }
    if attempts > 0 { return Self.backoff[min(attempts, Self.backoff.count) - 1] }
    return Self.delay
  }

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
    if let until, now < until, let reason, Self.whileComingBack.contains(reason) { return true }
    until = nil
    let wasLive = live
    live = false
    if let reason, wasLive ? Self.drops.contains(reason) : attempts > 0 && Self.stillAway.contains(reason) {
      attempts += 1
      if attempts <= Self.attemptsAfterDrop { return true }
    }
    attempts = 0
    return false
  }

  /// A picture arrived: the next end is an end again, or a drop to recover from.
  mutating func connected() {
    until = nil
    attempts = 0
    live = true
  }
}
