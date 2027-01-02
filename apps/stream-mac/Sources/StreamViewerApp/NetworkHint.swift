import Foundation

/// The weak-network hints a viewer window gives, each at most once, as a popover under the toolbar
/// item it is about (design board stream-weak-network-hints, round 1).
public enum NetworkHint: Hashable, Sendable {
  /// High Performance runs over TCP: RDP-UDP copes better with a slow network.
  case rdpUdp
  /// The stream is at Sharp (2×): the automatic density sends no more than the window shows.
  case qualityAuto

  /// Only while UDP would be new: once it is chosen it is tried, and after it broke down this session
  /// the PC's rdp-udp track is closed (RdpRecovery.overTcp), as it is on a PC that never opened it.
  static func rdpUdpHelps(rdpUp: Bool, udpChosen: Bool, trackOpen: Bool) -> Bool { rdpUp && !udpChosen && trackOpen }
}

/// Slow seconds in a row, one reading a second, judged for the hint that could help.
struct SlowNetwork {
  /// RDP over TCP: the ping over the control channel waits behind the same retransmits as the
  /// tunnel. Not yet measured against a PC.
  static let rttMs = 150.0
  /// No pong for this long counts as slow: one held up behind retransmits never reports its RTT.
  static let pongLate = 3.0
  /// The stream: the publisher's target bitrate held at a quarter of its ceiling or less. Measured
  /// 2027-01-02 (a Mac streamed to an Air over the LAN through dummynet, Sharp): 4 and 2 Mbit/s links
  /// held it there 28–30 s of 30 while frames dropped; a 10 Mbit/s link and a 160 ms delay, both
  /// smooth, at most 1 s. The round trip says nothing here: a long delay alone stays smooth.
  static let encoderShare = 0.25
  static let seconds = 5

  struct Reading: Equatable {
    var rttMs: Double?
    /// Seconds since the last pong, when none came since the last reading.
    var sincePong: Double?
    /// The stream encoder's target over its ceiling.
    var encoderShare: Double?
  }

  private(set) var run = 0

  static func slow(_ reading: Reading, for hint: NetworkHint) -> Bool {
    if let late = reading.sincePong, late >= pongLate { return true }
    switch hint {
    case .rdpUdp: return (reading.rttMs ?? 0) >= rttMs
    case .qualityAuto: return reading.encoderShare.map { $0 <= encoderShare } ?? false
    }
  }

  /// True from the reading that completes a slow run.
  mutating func feed(_ reading: Reading, for hint: NetworkHint) -> Bool {
    run = Self.slow(reading, for: hint) ? run + 1 : 0
    return run >= Self.seconds
  }

  mutating func reset() { run = 0 }
}

/// One window's watch: the helper's stats as they come (one with each pong, about a second apart),
/// read once a second, and the hints already given.
struct NetworkWatch {
  private var slow = SlowNetwork()
  private var fresh: SlowNetwork.Reading?
  private var lastStats: TimeInterval?
  private var counting: NetworkHint?
  private(set) var given: Set<NetworkHint> = []

  mutating func stats(rttMs: Double?, encoderShare: Double?, now: TimeInterval) {
    fresh = .init(rttMs: rttMs, encoderShare: encoderShare)
    lastStats = now
  }

  /// This second's reading: the stats that came, else how late the next pong is.
  mutating func take(now: TimeInterval) -> SlowNetwork.Reading? {
    if let reading = fresh {
      fresh = nil
      return reading
    }
    return lastStats.map { .init(rttMs: nil, sincePong: now - $0) }
  }

  /// The hint to give now, given what could help at the moment (nil: nothing, which starts the run over).
  mutating func feed(_ reading: SlowNetwork.Reading?, hint: NetworkHint?) -> NetworkHint? {
    if hint != counting {
      counting = hint
      slow.reset()
    }
    guard let hint, let reading, !given.contains(hint), slow.feed(reading, for: hint) else { return nil }
    given.insert(hint)
    return hint
  }
}
