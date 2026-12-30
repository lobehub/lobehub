import StreamProtocol

// Ports of host/bitrate.ts, congestion/aimd.ts and host/quality.ts: the same numbers, so a native
// publisher adapts like the Electron one.

public struct BitrateProfile: Equatable, Sendable {
  public var initial: Int
  public var max: Int
  public var min: Int
}

public enum SourceClass: Sendable { case display, simulator }

public enum Bitrate {
  private static let display = (internet: BitrateProfile(initial: 12_000_000, max: 25_000_000, min: 1_000_000),
                                lan: BitrateProfile(initial: 40_000_000, max: 100_000_000, min: 2_000_000))
  private static let simulator = (internet: BitrateProfile(initial: 8_000_000, max: 12_000_000, min: 1_000_000),
                                  lan: BitrateProfile(initial: 12_000_000, max: 30_000_000, min: 1_000_000))
  private static let pacingHeadroom = 2.4

  public static func profile(_ kind: SourceClass, link: StreamLink?) -> BitrateProfile {
    let set = kind == .display ? display : simulator
    return link == .lan ? set.lan : set.internet
  }

  /// The profile under the viewer's own ceiling, which may also lie above the path's usual one.
  public static func limit(_ profile: BitrateProfile, to maxBitrate: Int?) -> BitrateProfile {
    guard let maxBitrate else { return profile }
    return .init(initial: Swift.min(profile.initial, maxBitrate), max: maxBitrate, min: Swift.min(profile.min, maxBitrate))
  }

  /// The viewer's ceiling, lowered to the plan's relay bitrate while the session goes through the
  /// relay: relayed bytes are metered, direct and LAN ones are not.
  public static func relayedCeiling(link: StreamLink?, maxBitrate: Int?, relayMbps: Double?) -> Int? {
    guard link == .relay, let relayMbps else { return maxBitrate }
    let relay = Int(relayMbps * 1_000_000)
    return maxBitrate.map { Swift.min($0, relay) } ?? relay
  }

  public static func pacing(link: StreamLink?, maxBitrate: Int = 0) -> Double {
    Swift.max(link == .lan ? 250_000_000 : 60_000_000, Double(maxBitrate) * pacingHeadroom)
  }
}

/// What the viewer's receiver reports say about the path.
public struct CongestionSignal: Sendable {
  public var delayGradientMs: Double
  public var intervalMs: Double
  public var lost: Int
  public var receivedPackets: Int
  public init(delayGradientMs: Double, intervalMs: Double, lost: Int, receivedPackets: Int) {
    self.delayGradientMs = delayGradientMs; self.intervalMs = intervalMs; self.lost = lost; self.receivedPackets = receivedPackets
  }
  public init(_ report: StatsReport) {
    self.init(delayGradientMs: report.delayGradientMs, intervalMs: report.intervalMs, lost: report.lost,
              receivedPackets: report.receivedPackets)
  }
}

/// Additive-increase / multiplicative-decrease bitrate control driven by the viewer's receiver
/// reports (every ~100 ms): +5 %/s while the link is clean, ×0.85 on loss above 5 % or a queueing
/// delay that keeps rising.
public struct AimdController: Sendable {
  private static let lossThreshold = 0.05
  private static let risingDelayMs = 5.0
  private static let decreaseFactor = 0.85
  private static let increasePerSecond = 0.05
  private static let holdAfterDecreaseMs = 300.0

  private var bitrate: Double
  private var lastUpdateMs: Double?
  private var lastDecreaseMs = -Double.infinity
  private var risingReports = 0
  private var min: Double
  private var max: Double

  public init(_ limits: BitrateProfile) {
    bitrate = Double(limits.initial)
    min = Double(limits.min)
    max = Double(limits.max)
  }

  public var current: Int { Int(bitrate.rounded()) }

  /// New limits for a running stream. A rate that sat at the old ceiling says nothing about the
  /// network, so it goes on from `initial` rather than climbing there at 5 %/s.
  public mutating func setLimits(_ limits: BitrateProfile) {
    if bitrate >= max { bitrate = Swift.max(bitrate, Double(limits.initial)) }
    max = Double(limits.max)
    min = Double(limits.min)
    bitrate = Swift.min(max, Swift.max(min, bitrate))
  }

  public mutating func update(_ signal: CongestionSignal, nowMs: Double) -> Int {
    let elapsedMs = nowMs - (lastUpdateMs ?? nowMs - signal.intervalMs)
    lastUpdateMs = nowMs
    let total = signal.lost + signal.receivedPackets
    let lossy = total > 0 && Double(signal.lost) / Double(total) > Self.lossThreshold
    risingReports = signal.delayGradientMs > Self.risingDelayMs ? risingReports + 1 : 0
    let congested = lossy || risingReports >= 2
    if congested {
      if nowMs - lastDecreaseMs >= Self.holdAfterDecreaseMs {
        bitrate *= Self.decreaseFactor
        lastDecreaseMs = nowMs
      }
    } else if risingReports == 0 {
      bitrate *= 1 + Self.increasePerSecond * elapsedMs / 1000
    }
    bitrate = Swift.min(max, Swift.max(min, bitrate))
    return current
  }
}

public enum QualityChange: Equatable, Sendable { case none, reopen, retune }

extension QualityChange {
  /// What new limits ask of the running source: a Mac encoder takes a new bitrate as it runs, but
  /// its picture size is set when capture opens.
  public static func between(_ previous: StreamQuality, _ next: StreamQuality, kind: StreamSourceKind) -> QualityChange {
    let bitrate = previous.maxBitrate != next.maxBitrate
    if kind == .android { return bitrate ? .reopen : .none }
    let resized = previous.maxShortSide != next.maxShortSide || previous.scale != next.scale
    if resized && (kind == .display || kind == .window) { return .reopen }
    return bitrate ? .retune : .none
  }
}

public enum StreamSourceKind: Sendable { case display, window, simulator, android }

extension StreamSource {
  public var kind: StreamSourceKind {
    switch self {
    case .display: .display
    case .window: .window
    case .simulator: .simulator
    case .android: .android
    }
  }
}
