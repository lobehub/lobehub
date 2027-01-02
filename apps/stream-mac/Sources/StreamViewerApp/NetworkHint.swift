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

/// Slow seconds, one reading a second, judged for the hint that could help.
struct SlowNetwork {
  /// RDP over TCP: the ping over the control channel waits behind the same retransmits as the
  /// tunnel, so loss shows as round-trip spikes. Measured 2027-01-02 (this Mac to a Windows PC over
  /// the LAN, High Performance over TCP, a full-screen animation, dummynet both ways): 30 ms each
  /// way with 1/3/5 % loss took the picture from 22 to 7/4/3 fps while 4/5/16 of 37 readings reached
  /// 150 ms; 100 ms each way took it to 13 fps with every reading over 200 ms. Clean links, 30 ms each
  /// way alone or with a 10 Mbit/s cap, peaked at 100 and 119 ms.
  static let rttMs = 150.0
  /// RDP: this many slow readings among the last `rdpWindow`. Loss spikes come and go, so a run in a
  /// row missed 1 and 3 % loss; this caught them in 15 and 9 s, 5 % in 6 s, 100 ms each way in 4 s.
  static let rdpSlow = 3
  static let rdpWindow = 10
  /// No pong for this long counts as slow: one held up behind retransmits never reports its RTT.
  static let pongLate = 3.0
  /// The stream: the publisher's target bitrate held at a quarter of its ceiling or less. Measured
  /// 2027-01-02 (a Mac streamed to an Air over the LAN through dummynet, Sharp): 4 and 2 Mbit/s links
  /// held it there 28–30 s of 30 while frames dropped; a 10 Mbit/s link and a 160 ms delay, both
  /// smooth, at most 1 s. The round trip says nothing here: a long delay alone stays smooth.
  static let encoderShare = 0.25
  /// The stream: this many slow readings in a row.
  static let seconds = 5

  struct Reading: Equatable {
    var rttMs: Double?
    /// Seconds since the last pong, when none came since the last reading.
    var sincePong: Double?
    /// The stream encoder's target over its ceiling.
    var encoderShare: Double?
  }

  /// The latest readings, newest last, as slow or not.
  private(set) var recent: [Bool] = []

  static func slow(_ reading: Reading, for hint: NetworkHint) -> Bool {
    if let late = reading.sincePong, late >= pongLate { return true }
    switch hint {
    case .rdpUdp: return (reading.rttMs ?? 0) >= rttMs
    case .qualityAuto: return reading.encoderShare.map { $0 <= encoderShare } ?? false
    }
  }

  /// True from the reading that makes the network slow for this hint.
  mutating func feed(_ reading: Reading, for hint: NetworkHint) -> Bool {
    recent.append(Self.slow(reading, for: hint))
    if recent.count > max(Self.rdpWindow, Self.seconds) { recent.removeFirst() }
    switch hint {
    case .rdpUdp:
      return recent.suffix(Self.rdpWindow).filter { $0 }.count >= Self.rdpSlow
    case .qualityAuto:
      let run = recent.suffix(Self.seconds)
      return run.count == Self.seconds && run.allSatisfy { $0 }
    }
  }

  mutating func reset() { recent = [] }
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
