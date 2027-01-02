import Foundation
import StreamProtocol

/// A Simulator's body for the viewer to draw around its picture (sources/deviceBody.ts): Xcode's
/// DeviceKit chrome for the device type, its buttons placed from the chrome's input images, and a
/// foldable's inner display laid on its side.
public enum DeviceBodies {
  static let chromeDirectory = "/Library/Developer/DeviceKit/Chrome"

  struct Chrome: Decodable {
    struct Images: Decodable {
      struct Sizing: Decodable { var bottomHeight, leftWidth, rightWidth, topHeight: Double }
      var sizing: Sizing
    }
    struct Input: Decodable {
      struct Offsets: Decodable { struct Point: Decodable { var x, y: Double }; var normal: Point }
      var align, anchor, image, name: String
      var offsets: Offsets
    }
    struct Paths: Decodable {
      struct Border: Decodable { var cornerRadiusX: Double }
      var simpleOutsideBorder: Border
    }
    var images: Images
    var inputs: [Input]
    var paths: Paths
  }

  struct Display {
    var chromeIdentifier: String?
    var cornerRadiusUL: Double
    var cornerRadiusUR: Double?
    var displayType: String?
    var height, scale, width: Double

    /// From capabilities.plist's displays (numbers may be strings there).
    init?(_ entry: Any) {
      guard let dict = entry as? [String: Any] else { return nil }
      func number(_ key: String) -> Double? {
        if let n = dict[key] as? NSNumber { return n.doubleValue }
        if let s = dict[key] as? String { return Double(s) }
        return nil
      }
      guard let height = number("height"), height > 0, let width = number("width"), width > 0,
            let scale = number("scale"), scale > 0 else { return nil }
      self.height = height; self.width = width; self.scale = scale
      cornerRadiusUL = number("cornerRadiusUL") ?? 0
      cornerRadiusUR = number("cornerRadiusUR")
      chromeIdentifier = dict["chromeIdentifier"] as? String
      displayType = dict["displayType"] as? String
    }
  }

  /// A PDF's page size, from its MediaBox.
  static func pdfPageSize(_ pdf: String) -> CGSize? {
    let pattern = try! NSRegularExpression(pattern: #"MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]"#)
    guard let match = pattern.firstMatch(in: pdf, range: NSRange(pdf.startIndex..., in: pdf)),
          let w = Range(match.range(at: 1), in: pdf), let h = Range(match.range(at: 2), in: pdf),
          let width = Double(pdf[w]), let height = Double(pdf[h]) else { return nil }
    return CGSize(width: width, height: height)
  }

  // The inner display and its chrome are described standing up, but a foldable opens on its side.
  static func fold(outer: Display, inner: (chrome: Chrome, display: Display)) -> DeviceBody.Fold {
    let sizing = inner.chrome.images.sizing
    let screen = (height: inner.display.width / inner.display.scale, width: inner.display.height / inner.display.scale)
    return DeviceBody.Fold(
      height: sizing.leftWidth + screen.height + sizing.rightWidth, hingeRadius: outer.cornerRadiusUL,
      screen: DeviceScreen(height: screen.height, radius: inner.display.cornerRadiusUL, width: screen.width,
                           x: sizing.bottomHeight, y: sizing.leftWidth),
      width: sizing.bottomHeight + screen.width + sizing.topHeight)
  }

  static func layout(chrome: Chrome, display: Display, imageSizes: [String: CGSize],
                     inner: (chrome: Chrome, display: Display)?, model: String) -> DeviceBody {
    let sizing = chrome.images.sizing
    let screen = (height: display.height / display.scale, width: display.width / display.scale)
    let width = sizing.leftWidth + screen.width + sizing.rightWidth
    let height = sizing.topHeight + screen.height + sizing.bottomHeight
    var buttons: [DeviceBody.Button] = []
    var homeButton: DeviceBody.HomeButton?
    for input in chrome.inputs {
      guard let size = imageSizes[input.image] else { continue }
      let offset = input.offsets.normal
      switch input.anchor {
      case "left", "right":
        buttons.append(.init(length: size.height, offset: offset.y, side: input.anchor == "left" ? .left : .right))
      case "top":
        buttons.append(.init(length: size.width, offset: input.align == "trailing" ? width + offset.x - size.width : offset.x, side: .top))
      default:
        if input.name == "home" { homeButton = .init(diameter: size.width, y: height + offset.y + size.height / 2) }
      }
    }
    return DeviceBody(
      buttons: buttons, fold: inner.map { fold(outer: display, inner: $0) }, height: height, homeButton: homeButton, model: model,
      radius: chrome.paths.simpleOutsideBorder.cornerRadiusX,
      screen: DeviceScreen(height: screen.height, radius: display.cornerRadiusUR ?? display.cornerRadiusUL, width: screen.width,
                           x: sizing.leftWidth, y: sizing.topHeight),
      width: width)
  }

  /// The device type's name and bundle for a Simulator, from `simctl list -j`.
  static func deviceType(_ json: Data, udid: String) -> (name: String, bundlePath: String)? {
    guard let root = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
          let devices = root["devices"] as? [String: [[String: Any]]], let types = root["devicetypes"] as? [[String: Any]],
          let device = devices.values.joined().first(where: { $0["udid"] as? String == udid }),
          let typeId = device["deviceTypeIdentifier"] as? String,
          let type = types.first(where: { $0["identifier"] as? String == typeId }),
          let name = type["name"] as? String, let bundlePath = type["bundlePath"] as? String else { return nil }
    return (name, bundlePath)
  }

  struct Failure: Error, CustomStringConvertible { var description: String }

  static func chrome(_ identifier: String, root: String = chromeDirectory) throws -> (Chrome, URL) {
    let prefix = "com.apple.dt.devicekit.chrome."
    guard identifier.hasPrefix(prefix) else { throw Failure(description: "Unknown device chrome \(identifier).") }
    let directory = URL(fileURLWithPath: root)
      .appendingPathComponent("\(identifier.dropFirst(prefix.count)).devicechrome/Contents/Resources")
    let data = try Data(contentsOf: directory.appendingPathComponent("chrome.json"))
    return (try JSONDecoder().decode(Chrome.self, from: data), directory)
  }

  /// Reads the body of a device type bundle (its profile and capabilities) with the chrome under `chromeRoot`.
  static func read(bundlePath: String, model: String, chromeRoot: String = chromeDirectory) throws -> DeviceBody {
    let resources = URL(fileURLWithPath: bundlePath).appendingPathComponent("Contents/Resources")
    func plist(_ name: String) throws -> [String: Any] {
      let data = try Data(contentsOf: resources.appendingPathComponent(name))
      return try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] ?? [:]
    }
    guard let identifier = try plist("profile.plist")["chromeIdentifier"] as? String,
          let displays = (try plist("capabilities.plist")["capabilities"] as? [String: Any])?["displays"] as? [Any],
          let first = displays.first, let display = Display(first) else {
      throw Failure(description: "\(model) has no display description.")
    }
    let (chrome, directory) = try chrome(identifier, root: chromeRoot)
    var sizes: [String: CGSize] = [:]
    for image in Set(chrome.inputs.map(\.image)) {
      let pdf = (try? Data(contentsOf: directory.appendingPathComponent("\(image).pdf"))).map { String(decoding: $0, as: UTF8.self) } ?? ""
      sizes[image] = pdfPageSize(pdf)
    }
    let innerDisplay = displays.dropFirst().compactMap(Display.init).first { $0.displayType == "integrated" && $0.chromeIdentifier != nil }
    let inner = try innerDisplay.map { (try Self.chrome($0.chromeIdentifier!, root: chromeRoot).0, $0) }
    return layout(chrome: chrome, display: display, imageSizes: sizes, inner: inner, model: model)
  }

  public static func read(udid: String) throws -> DeviceBody {
    guard let type = deviceType(try Simulators.simctl(["list", "-j"]), udid: udid) else {
      throw Failure(description: "Simulator \(udid) has no known device type.")
    }
    return try read(bundlePath: type.bundlePath, model: type.name)
  }
}
