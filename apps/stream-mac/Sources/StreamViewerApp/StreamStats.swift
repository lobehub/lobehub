import Foundation

/// What the stats panel shows, as the Electron viewer's formatStats lays it out: the picture (codec,
/// size, frame rate, received and encoded bitrate, how it is connected), the network (round trip,
/// access units received) and the sound. The decoding and host-to-picture times it also shows are
/// not measurable here (the system's video layer decodes).
struct StreamStats: Equatable {
  var codec: String?
  var width = 0
  var height = 0
  var fps = 0
  var receivedBps: Int?
  var encoderBps: Int?
  /// lan, direct or relay.
  var link: String?
  var rttMs: Double?
  var received = 0
  var audioPlayed: Int?
  var audioDropped = 0

  private static let linkLabel = ["direct": "P2P", "lan": "LAN", "relay": "relay"]

  private static func mbps(_ bps: Int) -> String { String(format: "%.1f", Double(bps) / 1_000_000) }

  var lines: [String] {
    var picture = [codec ?? "--"]
    if width > 0, height > 0 { picture.append("\(width)×\(height)") }
    picture.append("\(fps) fps")
    if let receivedBps {
      picture.append(encoderBps.map { "\(Self.mbps(receivedBps)) / \(Self.mbps($0)) Mbps" } ?? "\(Self.mbps(receivedBps)) Mbps")
    }
    if let link, let label = Self.linkLabel[link] { picture.append(label) }
    var out = [picture.joined(separator: " · ")]
    if let rttMs { out.append(String(format: "net %.1fms · received %d", rttMs, received)) }
    if let audioPlayed { out.append("sound · played \(audioPlayed)/s · dropped \(audioDropped)") }
    return out
  }
}
