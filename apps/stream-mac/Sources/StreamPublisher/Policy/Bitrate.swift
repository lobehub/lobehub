import StreamProtocol

// Based on host/bitrate.ts, congestion/aimd.ts and host/quality.ts. Native LAN desktops also
// compare encoder output with receiver feedback to detect a stuck low target.

public struct BitrateProfile: Equatable, Sendable {
  public var initial: Int
  public var max: Int
  public var min: Int
  /// How fast a clean path climbs, as a share of the rate per second.
  public var increasePerSecond = 0.05
  /// Backs off on delay only when it has stood this many ms above its recent low for three reports
  /// and is not draining; nil keeps the rule of two rising reports in a row. Capture-to-arrival
  /// delay also counts capture and encoding: on a LAN with room to spare it wanders over ~70 ms.
  public var queueLimitMs: Double?
}

public enum SourceClass: Sendable { case display, simulator }

public enum Bitrate {
  private static let display = (internet: BitrateProfile(initial: 12_000_000, max: 25_000_000, min: 1_000_000),
                                lan: BitrateProfile(initial: 40_000_000, max: 100_000_000, min: 2_000_000,
                                                    increasePerSecond: 0.15, queueLimitMs: 100))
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
    var limited = profile
    limited.initial = Swift.min(profile.initial, maxBitrate)
    limited.max = maxBitrate
    limited.min = Swift.min(profile.min, maxBitrate)
    return limited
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

  /// How fast packets may leave: the path's rate, so an IDR goes out in a few ms, except while loss
  /// is recent. Then a multiple of the target: behind a bottleneck with a shallow queue an IDR sent
  /// at 250 Mbps overflows it, the viewer asks for another, and that one overflows it too, however
  /// low the target goes.
  public static func pacing(link: StreamLink?, maxBitrate: Int, lossBitrate: Int?) -> Double {
    let usual = pacing(link: link, maxBitrate: maxBitrate)
    guard let lossBitrate else { return usual }
    return Swift.min(usual, Double(lossBitrate) * pacingHeadroom)
  }

  /// Whether a new pacing rate is worth a new pacer, which starts with an empty queue: only when it
  /// moves by a quarter or more.
  public static func repace(applied: Double?, to next: Double) -> Bool {
    guard let applied else { return true }
    return next >= applied * 1.25 || next <= applied / 1.25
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

/// A LAN desktop can keep delivering tiny frames while capture-to-arrival delay oscillates.
/// Observe both ends: few received bytes alone could just mean the network stopped delivering.
private struct DesktopLoad: Sendable {
  private static let lightBytesPerMs = 4_000_000.0 / 8 / 1000
  private var durationMs = 0.0, sent = 0.0, received = 0.0, riseMs = 0.0

  /// Whether a light picture has gone through whole for the last two seconds.
  mutating func observe(_ report: StatsReport, encodedBytes: Int?, elapsedMs: Double) -> Bool {
    // At most 4 Mbps (a tenth of the LAN starting budget), and consecutive feedback only.
    let interval = Swift.min(elapsedMs, report.intervalMs)
    guard let encodedBytes, report.lost == 0, interval > 0, elapsedMs <= 300, report.intervalMs <= 300,
          Double(encodedBytes) <= Self.lightBytesPerMs * elapsedMs,
          Double(report.receivedBytes) <= Self.lightBytesPerMs * report.intervalMs else {
      self = .init()
      return false
    }
    durationMs += interval
    sent += Double(encodedBytes)
    received += Double(report.receivedBytes)
    riseMs = Swift.max(0, riseMs + report.delayGradientMs)
    // A sustained queue must still cause backoff, even on a low-bandwidth link.
    if riseMs >= 25 {
      self = .init()
      return false
    }
    guard durationMs >= 2000 else { return false }
    // Allow a spike at the end of the observation window to unwind on the next report.
    // Bound the window so older deliveries cannot mask a newly stalled receiver.
    let stable = received >= sent * 0.9 && (encodedBytes == 0 || report.receivedBytes > 0) && riseMs <= 5
    if stable || durationMs >= 2500 { self = .init() }
    return stable
  }
}

/// Additive-increase / multiplicative-decrease bitrate control driven by the viewer's receiver
/// reports (every ~100 ms): +5 %/s while the link is clean (the profile's rate on a LAN), ×0.85 on
/// loss above 5 % or a queueing delay that keeps rising.
public struct AimdController: Sendable {
  private static let lossThreshold = 0.05
  private static let risingDelayMs = 5.0
  private static let decreaseFactor = 0.85
  private static let holdAfterDecreaseMs = 300.0
  /// How far back the delay's low is taken from: long enough to span a burst, short enough that
  /// clock drift between the Macs and slow shifts in encoding time are forgotten.
  private static let queueWindowMs = 5000.0
  private static let queuedReportsToCut = 3
  /// How long after the last lossy report the pacer follows the target.
  private static let lossMemoryMs = 10_000.0

  private var desktopLoad = DesktopLoad()
  private var lastRefreshMs = -Double.infinity
  private var initial: Double
  private var bitrate: Double
  private var lastUpdateMs: Double?
  private var lastDecreaseMs = -Double.infinity
  private var lastCut: (at: Double, gaps: Double?, rise: Double?)?
  private var lastLossMs = -Double.infinity
  private var risingReports = 0
  /// The delay summed from the reports' gradients, its lows over the last few seconds (oldest
  /// first, each lower than the next), and how many reports in a row it stood over the limit.
  private var delayMs = 0.0
  private var lows: [(atMs: Double, delayMs: Double)] = []
  private var queuedReports = 0
  private var min: Double
  private var max: Double
  private var increasePerSecond: Double
  private var queueLimitMs: Double?

  public init(_ limits: BitrateProfile) {
    initial = Double(limits.initial)
    bitrate = initial
    min = Double(limits.min)
    max = Double(limits.max)
    increasePerSecond = limits.increasePerSecond
    queueLimitMs = limits.queueLimitMs
  }

  public var current: Int { Int(bitrate.rounded()) }

  /// The target while loss is recent, for the pacer to follow; nil on a clean path.
  public func lossBitrate(nowMs: Double) -> Int? {
    nowMs - lastLossMs < Self.lossMemoryMs ? current : nil
  }

  func report(link: StreamLink?, nowMs: Double) -> ControlMessage.EncoderReport {
    var report = ControlMessage.EncoderReport(bitrate: current, link: link)
    report.ceiling = Int(max)
    if lastRefreshMs.isFinite { report.recoverySecondsAgo = Int((nowMs - lastRefreshMs) / 1000) }
    if let cut = lastCut {
      report.lastCut = .init(secondsAgo: Int((nowMs - cut.at) / 1000), gapPercent: cut.gaps, riseMs: cut.rise)
    }
    return report
  }

  /// New limits for a running stream. A rate that sat at the old ceiling says nothing about the
  /// network, so it goes on from `initial` rather than climbing there at 5 %/s.
  public mutating func setLimits(_ limits: BitrateProfile) {
    desktopLoad = .init()
    initial = Double(limits.initial)
    if bitrate >= max { bitrate = Swift.max(bitrate, initial) }
    max = Double(limits.max)
    min = Double(limits.min)
    increasePerSecond = limits.increasePerSecond
    queueLimitMs = limits.queueLimitMs
    bitrate = Swift.min(max, Swift.max(min, bitrate))
  }

  mutating func update(_ report: StatsReport, lanDesktopBytes: Int?, nowMs: Double) -> (bitrate: Int, refresh: Bool) {
    let elapsed = lastUpdateMs.map { nowMs - $0 } ?? report.intervalMs
    let stable = desktopLoad.observe(report, encodedBytes: lanDesktopBytes, elapsedMs: elapsed)
    let next = update(CongestionSignal(report), nowMs: nowMs)
    // A new compression session clears accumulated rate-control debt and repaints static text.
    // Keep the viewer's cap and avoid repeatedly bursting on a weak LAN.
    guard stable, risingReports == 0, bitrate < initial / 2,
          nowMs - lastDecreaseMs >= 2000, nowMs - lastRefreshMs >= 15_000 else { return (next, false) }
    lastRefreshMs = nowMs
    bitrate = initial
    return (current, true)
  }

  public mutating func update(_ signal: CongestionSignal, nowMs: Double) -> Int {
    let elapsedMs = nowMs - (lastUpdateMs ?? nowMs - signal.intervalMs)
    lastUpdateMs = nowMs
    let total = Double(signal.lost) + Double(signal.receivedPackets)
    let gapFraction = total > 0 ? Double(signal.lost) / total : 0
    let lossy = gapFraction > Self.lossThreshold
    if lossy { lastLossMs = nowMs }
    risingReports = signal.delayGradientMs > Self.risingDelayMs ? risingReports + 1 : 0
    var delayCut = risingReports >= 2
    if let queueLimitMs {
      // A burst or a hitch drains within a report or two; only a queue that stays says the path
      // has no more room.
      queuedReports = queued(signal.delayGradientMs, nowMs: nowMs) >= queueLimitMs ? queuedReports + 1 : 0
      delayCut = queuedReports >= Self.queuedReportsToCut && signal.delayGradientMs >= 0
    }
    let congested = lossy || delayCut
    if congested {
      if nowMs - lastDecreaseMs >= Self.holdAfterDecreaseMs {
        // Record the signal at the decision, not a later clean report at the next HUD tick.
        if bitrate > min {
          lastCut = (nowMs, lossy ? gapFraction * 100 : nil, delayCut ? signal.delayGradientMs : nil)
        }
        bitrate *= Self.decreaseFactor
        lastDecreaseMs = nowMs
      }
    } else if risingReports == 0 {
      bitrate *= 1 + increasePerSecond * elapsedMs / 1000
    }
    bitrate = Swift.min(max, Swift.max(min, bitrate))
    return current
  }

  /// How far the delay stands above its low over the window, once this report's gradient is in.
  private mutating func queued(_ gradientMs: Double, nowMs: Double) -> Double {
    delayMs += gradientMs
    while let first = lows.first, nowMs - first.atMs > Self.queueWindowMs { lows.removeFirst() }
    while let last = lows.last, last.delayMs >= delayMs { lows.removeLast() }
    lows.append((nowMs, delayMs))
    return delayMs - lows[0].delayMs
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
