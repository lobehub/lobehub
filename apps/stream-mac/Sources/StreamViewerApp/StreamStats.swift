import Foundation
import StreamLink
import StreamProtocol

/// Rates are per second. Packet and frame events are counts over the latest sampling interval.
struct StreamStats: Equatable {
  var codec: String?
  var width = 0
  var height = 0
  var fps = 0
  var receivedBps: Int?
  var encoder: ControlMessage.EncoderReport?
  var network: ViewerLinkMessage.Network?
  var isRdp = false
  var playback: Playback?

  struct Playback: Equatable, Sendable {
    var total, dropped, corrupt: Int

    func since(_ old: Playback?) -> Playback? {
      guard let old, total >= old.total, dropped >= old.dropped, corrupt >= old.corrupt else { return nil }
      return .init(total: total - old.total, dropped: dropped - old.dropped, corrupt: corrupt - old.corrupt)
    }
  }

  /// lan, direct or relay.
  var link: String?
  var rttMs: Double?
  var received = 0
  var audioPlayed: Int?
  var audioDropped = 0

  private static let linkLabel = ["direct": "P2P", "lan": "LAN", "relay": "relay"]

  private static func mbps(_ bps: Int) -> String {
    String(format: bps < 1_000_000 ? "%.2f" : "%.1f", Double(bps) / 1_000_000)
  }

  var lines: [String] {
    var picture = [codec ?? "--"]
    if width > 0, height > 0 { picture.append("\(width)×\(height)") }
    picture.append(isRdp ? "\(fps) fps" : "rx \(fps) fps")
    if let link, let label = Self.linkLabel[link] { picture.append(label) }
    if let rttMs { picture.append(String(format: "RTT %.1f ms", rttMs)) }
    var out = [picture.joined(separator: " · ")]
    if let network, let local = network.local, let remote = network.remote {
      let kind = encoder?.networkType.flatMap { ["Wi-Fi", "Ethernet"].contains($0) ? $0 : nil }
      let host = remote + (kind.map { " (\($0))" } ?? "")
      let viewer = local + (network.networkType.map { " (\($0))" } ?? "")
      let label = link == "relay" ? "ICE relay" : "ICE"
      if host.count + viewer.count > 48 {
        out += ["\(label) remote \(host)", "\(label) local \(viewer)"]
      } else {
        out.append("\(label) \(host) → \(viewer)")
      }
    }
    var rates: [String] = []
    if let video = encoder?.video { rates.append("encoded \(Self.mbps(video.outputBps))") }
    if let receivedBps { rates.append("rx \(Self.mbps(receivedBps))") }
    if let encoder {
      rates.append("target \(Self.mbps(encoder.bitrate))")
      if let ceiling = encoder.ceiling { rates.append("max \(Self.mbps(ceiling))") }
    }
    if !rates.isEmpty { out.append(rates.joined(separator: " · ") + " Mbps") }
    if let video = encoder?.video {
      var host = "capture \(video.inputFps) → encode \(video.outputFps) fps"
      if let duration = video.captureToOutputMs { host += String(format: " · avg %.1f ms", duration) }
      out.append(host)
      out.append("encoder skipped \(video.skipped) · errors \(video.errors) · keyframes \(video.keyframes)")
    }
    if let network, !isRdp {
      out.append("RTP \(network.packets) pkts · gaps \(network.gaps) · NACK \(network.nacks) · frame drops \(network.dropped)")
      var delay = String(format: "peak delay rise +%.1f ms", network.peakRiseMs)
      if let cut = encoder?.lastCut {
        delay += " · cut \(cut.secondsAgo)s ago"
        if let gaps = cut.gapPercent { delay += String(format: " · gaps %.1f%%", gaps) }
        if let rise = cut.riseMs { delay += String(format: " · delay +%.1f ms", rise) }
      }
      out.append(delay)
      if let age = encoder?.recoverySecondsAgo, age < 15 {
        out.append("LAN target restored · encoder refresh requested \(age)s ago")
      }
    }
    if let playback {
      out.append("playback \(playback.total) frames · dropped \(playback.dropped) · corrupt \(playback.corrupt)")
    }
    if received > 0 { out.append("received \(received) frames total") }
    if let audioPlayed { out.append("sound · played \(audioPlayed)/s · dropped \(audioDropped) total") }
    return out
  }
}
