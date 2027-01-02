import CoreGraphics
import StreamProtocol

/// Ports of sources/display.ts and sources/windows.ts sizing.
public enum CaptureSize {
  public struct Size: Equatable, Sendable {
    public var width: Int
    public var height: Int
    public init(width: Int, height: Int) { self.width = width; self.height = height }
  }

  /// The largest picture sent: beyond 4K the encoder no longer holds 60 fps.
  public static let maxOutput = Size(width: 3840, height: 2160)

  private static func evenFloor(_ value: Double) -> Int { Swift.max(2, Int((value / 2).rounded(.down)) * 2) }

  /// The display's aspect ratio scaled to fit the viewer's screen, 3840×2160 and the resolution the
  /// viewer chose, never above its native pixels, with even sides.
  public static func fitDisplay(pixelWidth: Int, pixelHeight: Int, viewport: Size? = nil, maxShortSide: Int? = nil) -> Size {
    let boundWidth = Double(Swift.min(maxOutput.width, viewport?.width ?? .max))
    let boundHeight = Double(Swift.min(maxOutput.height, viewport?.height ?? .max))
    let shortSide = Double(Swift.min(pixelWidth, pixelHeight))
    let scale = Swift.min(1, boundWidth / Double(pixelWidth), boundHeight / Double(pixelHeight),
                          maxShortSide.map { Double($0) / shortSide } ?? .infinity)
    return Size(width: evenFloor(Double(pixelWidth) * scale), height: evenFloor(Double(pixelHeight) * scale))
  }

  /// The viewer screen a capture is fitted to: 2x asks for full detail, 1x and the automatic choice
  /// off the LAN keep the picture no larger than the viewer can show.
  public static func viewport(link: StreamLink?, viewport: Size?, scale: Int?) -> Size? {
    if scale == 2 { return nil }
    if scale == 1 { return viewport }
    return link == .lan ? nil : viewport
  }

  /// A window: its points at the main display's backing scale (1 at the viewer's 1x), fitted like the display.
  public static func fitWindow(frame: CGRect, displayPixelWidth: Int, displayWidth: Double, scale: Int?,
                               viewport: Size?, maxShortSide: Int?) -> Size {
    let backing = scale == 1 ? 1 : (displayWidth > 0 ? Double(displayPixelWidth) / displayWidth : 1)
    return fitDisplay(pixelWidth: Swift.max(2, Int((frame.width * backing).rounded())),
                      pixelHeight: Swift.max(2, Int((frame.height * backing).rounded())),
                      viewport: viewport, maxShortSide: maxShortSide)
  }

  /// Whether the window changed size enough that its capture should be reopened.
  public static func windowResized(_ previous: CGRect, _ next: CGRect) -> Bool {
    abs(previous.width - next.width) >= 2 || abs(previous.height - next.height) >= 2
  }
}

/// transport/link.ts: only RFC 1918, link-local and ULA addresses on both ends count as the LAN.
public enum LinkClass {
  private static let privatePrefixes = ["10.", "192.168.", "169.254."]

  static func isPrivate(_ address: String) -> Bool {
    let lower = address.lowercased()
    if privatePrefixes.contains(where: lower.hasPrefix) || lower.hasPrefix("fe80:") { return true }
    if lower.hasPrefix("172."), let second = Int(lower.split(separator: ".").dropFirst().first ?? "") {
      return (16...31).contains(second)
    }
    // fc00::/7
    if lower.count >= 5, lower.hasPrefix("fc") || lower.hasPrefix("fd"),
       lower.dropFirst(2).prefix(2).allSatisfy(\.isHexDigit), lower.dropFirst(4).first == ":" {
      return true
    }
    return false
  }

  public static func classify(local: String, remote: String) -> StreamLink? {
    selectedPair(local: local, remote: remote)?.link
  }

  /// Only the selected ICE endpoints, never the related addresses or the rest of the SDP.
  public static func selectedPair(local: String, remote: String) -> (link: StreamLink, local: String, remote: String)? {
    func end(_ line: String) -> (address: String, type: String)? {
      let parts = line.split(separator: " ").map(String.init)
      guard let typ = parts.firstIndex(of: "typ"), typ >= 2, typ + 1 < parts.count else { return nil }
      return (parts[typ - 2], parts[typ + 1])
    }
    guard let l = end(local), let r = end(remote) else { return nil }
    let relay = l.type.lowercased().contains("relay") || r.type.lowercased().contains("relay")
    let link: StreamLink = relay ? .relay : (isPrivate(l.address) && isPrivate(r.address) ? .lan : .direct)
    return (link, l.address, r.address)
  }
}
