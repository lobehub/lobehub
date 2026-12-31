import CoreGraphics
import Foundation

/// How the Remote Desktop session is drawn for this Mac's screen. Sharp gives Windows every pixel
/// of a Retina screen and scales its text and controls up to match, so they read at their usual
/// size; Fast gives it one pixel per point, a quarter of the pixels to encode and send.
enum RdpScale: String, CaseIterable {
  case sharp, fast
}

/// What Windows is asked for: the desktop in pixels and its scale, and how many of those pixels
/// fall on one point of this Mac's window.
struct RdpLayout: Equatable {
  var width: UInt32
  var height: UInt32
  var desktopScale: UInt32
  var deviceScale: UInt32
  var pixelsPerPoint: CGFloat
}

enum RdpDisplay {
  /// Display Control's limits per monitor (MS-RDPEDISP 2.2.2.2.1); the width must be even.
  static let minSide: CGFloat = 200
  static let maxSide: CGFloat = 8192

  /// Windows' scale for `pixelsPerPoint`: the desktop's in percent (100..500), and the closest of
  /// the device scales it takes (100, 140, 180).
  static func scales(_ pixelsPerPoint: CGFloat) -> (desktop: UInt32, device: UInt32) {
    let desktop = UInt32(min(500, max(100, (pixelsPerPoint * 100).rounded())))
    let device: UInt32 = desktop < 120 ? 100 : desktop < 160 ? 140 : 180
    return (desktop, device)
  }

  static func pixelsPerPoint(_ scale: RdpScale, backing: CGFloat) -> CGFloat {
    scale == .sharp ? max(1, backing) : 1
  }

  /// The window's content (`points`) as a Display Control layout, within its limits and within
  /// the `area` Windows takes in all (nil: no limit said).
  static func layout(points: CGSize, backing: CGFloat, scale: RdpScale, area: UInt64? = nil) -> RdpLayout {
    let factor = pixelsPerPoint(scale, backing: backing)
    var width = max(1, points.width * factor), height = max(1, points.height * factor)
    if let area, area > 0, Double(width * height) > Double(area) {
      let shrink = (Double(area) / Double(width * height)).squareRoot()
      width *= shrink
      height *= shrink
    }
    let w = Int(min(maxSide, max(minSide, width.rounded(.down)))) & ~1
    let h = Int(min(maxSide, max(minSide, height.rounded(.down))))
    let (desktop, device) = scales(factor)
    return RdpLayout(width: UInt32(w), height: UInt32(h), desktopScale: desktop, deviceScale: device, pixelsPerPoint: factor)
  }

  /// The size the session starts at, before Display Control is up (or where Windows has none): the
  /// screen's, at most 3840 pixels on its long side, in multiples of 4.
  static func initial(screen: CGSize, backing: CGFloat, scale: RdpScale) -> RdpLayout {
    let longest = max(1, screen.width, screen.height)
    let factor = min(pixelsPerPoint(scale, backing: backing), 3840 / longest)
    let (desktop, device) = scales(max(1, factor))
    return RdpLayout(width: UInt32(max(800, (screen.width * factor / 4).rounded(.down) * 4)),
                     height: UInt32(max(600, (screen.height * factor / 4).rounded(.down) * 4)),
                     desktopScale: desktop, deviceScale: device, pixelsPerPoint: factor)
  }
}

/// The scale chosen for one PC, kept across windows; Sharp until one is chosen.
struct RdpScalePreference {
  private let defaults: UserDefaults
  private let key: String

  init(defaults: UserDefaults = .standard, deviceId: String) {
    self.defaults = defaults
    key = "lobehub.streaming.rdp-scale.\(deviceId)"
  }

  func read() -> RdpScale { defaults.string(forKey: key).flatMap(RdpScale.init(rawValue:)) ?? .sharp }

  func write(_ scale: RdpScale) { defaults.set(scale.rawValue, forKey: key) }
}
