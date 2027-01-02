import AppKit
import Foundation
import Security
import UniformTypeIdentifiers

/// The apps that stand for a remote Mac or one of its apps on this Mac (design "代理 app"): copies of
/// the viewer template, each with its own name, bundle id and icon, so Dock, ⌘Tab and Spotlight show
/// it like a local app. Signed ad-hoc here, without quarantine, in ~/Applications/LobeHub Remote/<Mac>/.
/// The helper's viewer socket admits them by the cdhash recorded when they were made.
public final class ProxyApps: @unchecked Sendable {
  public struct Spec: Equatable, Sendable {
    /// The remote Mac (its device id) and the name it goes by.
    public var deviceId: String
    public var macName: String
    /// The remote app; nil for the Mac's own viewer (its whole screen).
    public var bundleId: String?
    public var appName: String?
    /// The remote app's icon, PNG; nil keeps the template's.
    public var icon: Data?

    public init(deviceId: String, macName: String, bundleId: String? = nil, appName: String? = nil, icon: Data? = nil) {
      self.deviceId = deviceId; self.macName = macName; self.bundleId = bundleId; self.appName = appName; self.icon = icon
    }

    /// "Xcode — Studio", or the Mac's name for its own viewer.
    public var displayName: String { appName.map { "\($0) — \(macName)" } ?? macName }
  }

  public struct Record: Codable, Equatable, Sendable {
    public var path: String
    /// One per architecture slice of its executable: a process runs one of them.
    public var cdhashes: [String]
    public var deviceId: String
    public var bundleId: String?
    public var templateVersion: String
    /// FNV-1a of the icon it was made with, so the same icon does not make it again.
    public var iconDigest: String?
  }

  public enum Failure: Error, CustomStringConvertible {
    case template(String), sign(String)
    public var description: String {
      switch self {
      case let .template(message), let .sign(message): message
      }
    }
  }

  public let template: URL
  public let root: URL
  public let viewerSocket: String
  private let registry: URL
  private let lock = NSLock()
  private var records: [String: Record] = [:]

  /// `registry` keeps what was made (and the cdhashes to admit) across helper launches.
  public init(template: URL, root: URL, registry: URL, viewerSocket: String) {
    self.template = template; self.root = root; self.registry = registry; self.viewerSocket = viewerSocket
    if let data = try? Data(contentsOf: registry), let list = try? JSONDecoder().decode([Record].self, from: data) {
      records = Dictionary(list.map { ($0.path, $0) }, uniquingKeysWith: { $1 })
    }
  }

  public static var defaultRoot: URL {
    FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/LobeHub Remote", isDirectory: true)
  }

  /// The cdhashes of the apps made here, to admit on the viewer socket.
  public var cdhashes: [String] { lock.withLock { records.values.flatMap(\.cdhashes) } }

  /// The app for `spec`, made now when it is missing, was made from an older template, or its icon
  /// is new.
  @discardableResult
  public func ensure(_ spec: Spec) throws -> URL {
    let version = try templateVersion()
    let url = place(spec)
    let recorded = lock.withLock { records[url.path] }
    if let recorded, recorded.templateVersion == version, recorded.deviceId == spec.deviceId, recorded.bundleId == spec.bundleId,
       spec.icon.map({ Self.digest($0) == recorded.iconDigest }) ?? true, FileManager.default.fileExists(atPath: url.path) {
      return url
    }
    try make(spec, at: url, version: version)
    return url
  }

  /// <root>/<Mac name>/<app name>.app; a second Mac of the same name gets "<Mac name> (<short id>)"
  /// rather than taking over the first one's app.
  private func place(_ spec: Spec) -> URL {
    func app(in folder: String) -> URL {
      root.appendingPathComponent(folder, isDirectory: true)
        .appendingPathComponent(Self.folderName(spec.displayName) + ".app", isDirectory: true)
    }
    let plain = app(in: Self.folderName(spec.macName))
    guard let owner = lock.withLock({ records[plain.path]?.deviceId }), owner != spec.deviceId else { return plain }
    let short = String(spec.deviceId.filter { $0.isLetter || $0.isNumber }.prefix(8))
    return app(in: "\(Self.folderName(spec.macName)) (\(short))")
  }

  /// After an update: apps made from an older template are made again from this one, keeping their
  /// names and icons. One still running is left for the next time LobeHub opens it.
  public func refreshStale(isRunning: (String) -> Bool = { !NSRunningApplication.runningApplications(withBundleIdentifier: $0).isEmpty }) {
    guard let version = try? templateVersion() else { return }
    let stale = lock.withLock { records.values.filter { $0.templateVersion != version } }
    for record in stale {
      let url = URL(fileURLWithPath: record.path)
      guard let info = NSDictionary(contentsOf: url.appendingPathComponent("Contents/Info.plist")) as? [String: Any],
            let identifier = info["CFBundleIdentifier"] as? String, !isRunning(identifier),
            let macName = info["LHRemoteName"] as? String else { continue }
      let shown = info["CFBundleDisplayName"] as? String
      let appName = record.bundleId == nil ? nil : shown.map { $0.replacingOccurrences(of: " — \(macName)", with: "") }
      let icns = try? Data(contentsOf: url.appendingPathComponent("Contents/Resources/AppIcon.icns"))
      let spec = Spec(deviceId: record.deviceId, macName: macName, bundleId: record.bundleId, appName: appName)
      try? make(spec, at: url, version: version, kept: icns.map { ($0, record.iconDigest) })
    }
  }

  /// The bundle id: com.lobehub.remote.<Mac short id>[.<remote bundle id>].
  public static func bundleIdentifier(_ spec: Spec) -> String {
    let short = String(spec.deviceId.lowercased().filter { $0.isLetter || $0.isNumber }.prefix(12))
    let mac = short.isEmpty ? "mac" : short
    guard let bundle = spec.bundleId else { return "com.lobehub.remote.\(mac)" }
    let safe = bundle.map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" ? $0 : "-" }
    return "com.lobehub.remote.\(mac).\(String(safe))"
  }

  static func digest(_ data: Data) -> String {
    var hash: UInt64 = 0xcbf2_9ce4_8422_2325
    for byte in data { hash = (hash ^ UInt64(byte)) &* 0x100_0000_01b3 }
    return String(hash, radix: 16)
  }

  static func folderName(_ name: String) -> String {
    let cleaned = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return cleaned.isEmpty ? "Mac" : cleaned
  }

  // MARK: -

  private func templateVersion() throws -> String {
    let plist = template.appendingPathComponent("Contents/Info.plist")
    guard let info = NSDictionary(contentsOf: plist) as? [String: Any] else {
      throw Failure.template("The viewer template is missing at \(template.path).")
    }
    return info["LHTemplateVersion"] as? String ?? "0"
  }

  /// `kept`: the icon an app made before had (its .icns and the digest of the icon it came from).
  private func make(_ spec: Spec, at url: URL, version: String, kept: (icns: Data, digest: String?)? = nil) throws {
    let files = FileManager.default
    try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    // Built beside it and swapped in, so a running copy keeps its files until it quits.
    let staging = url.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString).app")
    try files.copyItem(at: template, to: staging)
    do {
      try writeInfo(spec, in: staging, version: version, icon: spec.icon != nil || kept != nil)
      if let icns = kept?.icns ?? spec.icon.flatMap(Self.badgedIcon) {
        try icns.write(to: staging.appendingPathComponent("Contents/Resources/AppIcon.icns"))
      }
      Self.stripQuarantine(staging)
      try Self.signAdHoc(staging)
      if files.fileExists(atPath: url.path) {
        _ = try files.replaceItemAt(url, withItemAt: staging)
      } else {
        try files.moveItem(at: staging, to: url)
      }
    } catch {
      try? files.removeItem(at: staging)
      throw error
    }
    let cdhashes = try Self.cdhashes(url)
    lock.withLock {
      records[url.path] = Record(path: url.path, cdhashes: cdhashes, deviceId: spec.deviceId, bundleId: spec.bundleId,
                                 templateVersion: version, iconDigest: spec.icon.map(Self.digest) ?? kept?.digest)
    }
    save()
    // Spotlight and Launch Services learn about it now rather than on their next scan.
    LSRegisterURL(url as CFURL, true)
  }

  private func writeInfo(_ spec: Spec, in app: URL, version: String, icon: Bool) throws {
    let plist = app.appendingPathComponent("Contents/Info.plist")
    guard var info = NSDictionary(contentsOf: plist) as? [String: Any] else { throw Failure.template("The viewer template has no Info.plist.") }
    info["CFBundleIdentifier"] = Self.bundleIdentifier(spec)
    // The menu bar shows this one; the old 15-character advice would cut "Xcode — Mac Studio".
    info["CFBundleName"] = spec.displayName
    info["CFBundleDisplayName"] = spec.displayName
    info["LHRemoteDeviceId"] = spec.deviceId
    info["LHRemoteName"] = spec.macName
    info["LHRemoteBundleId"] = spec.bundleId
    info["LHViewerSocket"] = viewerSocket
    // Opened with LobeHub quit, it starts LobeHub (the template sits in LobeHub.app/Contents/Helpers).
    let host = template.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    if host.pathExtension == "app" { info["LHHostApp"] = host.path }
    info["LHTemplateVersion"] = version
    if icon {
      // Its own .icns; the template's Assets.car (CFBundleIconName) would win over it on macOS 26.
      info["CFBundleIconFile"] = "AppIcon"
      info["CFBundleIconName"] = nil
    }
    try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents/Resources"), withIntermediateDirectories: true)
    guard (info as NSDictionary).write(to: plist, atomically: true) else { throw Failure.template("Could not write the viewer's Info.plist.") }
  }

  private func save() {
    let list = lock.withLock { Array(records.values) }.sorted { $0.path < $1.path }
    guard let data = try? JSONEncoder().encode(list) else { return }
    try? FileManager.default.createDirectory(at: registry.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? data.write(to: registry, options: .atomic)
  }

  /// The remote icon with a badge in its lower right corner saying it is on another Mac, as .icns.
  static func badgedIcon(_ png: Data) -> Data? {
    guard let source = NSImage(data: png) else { return nil }
    let out = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(out, UTType.icns.identifier as CFString, 6, nil) else { return nil }
    for size in [16, 32, 128, 256, 512, 1024] {
      guard let image = render(source, size: size) else { return nil }
      CGImageDestinationAddImage(destination, image, nil)
    }
    return CGImageDestinationFinalize(destination) ? out as Data : nil
  }

  private static func render(_ source: NSImage, size: Int) -> CGImage? {
    let side = CGFloat(size)
    guard let context = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    source.draw(in: NSRect(x: 0, y: 0, width: side, height: side))
    if size >= 32 {
      let badge = NSRect(x: side * 0.6, y: side * 0.02, width: side * 0.38, height: side * 0.38)
      NSColor.white.setFill()
      NSBezierPath(ovalIn: badge).fill()
      NSColor(calibratedRed: 0.1, green: 0.1, blue: 0.12, alpha: 1).setFill()
      NSBezierPath(ovalIn: badge.insetBy(dx: side * 0.02, dy: side * 0.02)).fill()
      if let symbol = NSImage(systemSymbolName: "display", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: side * 0.18, weight: .semibold).applying(.init(paletteColors: [.white]))) {
        let mark = symbol.size
        symbol.draw(in: NSRect(x: badge.midX - mark.width / 2, y: badge.midY - mark.height / 2, width: mark.width, height: mark.height))
      }
    }
    NSGraphicsContext.restoreGraphicsState()
    return context.makeImage()
  }

  /// A copy of something downloaded carries its quarantine flag, and a quarantined ad-hoc app is
  /// refused by Gatekeeper; made here, it is this Mac's own.
  static func stripQuarantine(_ url: URL) {
    var paths = [url.path]
    if let walker = FileManager.default.enumerator(atPath: url.path) {
      for case let relative as String in walker { paths.append(url.appendingPathComponent(relative).path) }
    }
    for path in paths { removexattr(path, "com.apple.quarantine", XATTR_NOFOLLOW) }
  }

  static func signAdHoc(_ url: URL) throws {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
    // The hardened runtime keeps code from being injected into it under the cdhash the socket admits.
    process.arguments = ["--force", "--deep", "--sign", "-", "--options", "runtime", "--timestamp=none", url.path]
    let errors = Pipe()
    process.standardError = errors
    process.standardOutput = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else {
      throw Failure.sign(String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self))
    }
  }

  /// The code directory hashes of a signed bundle, hex, one per slice of its executable: the
  /// default Security picks (arm64e.x1, say) is not always the one that runs (arm64e).
  static func cdhashes(_ url: URL) throws -> [String] {
    let executable = Bundle(url: url)?.executableURL ?? url
    let offsets = fatOffsets(executable)
    if offsets.isEmpty { return [try cdhash(url, attributes: [:])] }
    return try offsets.map { try cdhash(url, attributes: [kSecCodeAttributeUniversalFileOffset as String: NSNumber(value: $0)]) }
  }

  /// The file offsets of a universal binary's slices; empty for a thin one.
  static func fatOffsets(_ executable: URL) -> [UInt64] {
    guard let handle = try? FileHandle(forReadingFrom: executable) else { return [] }
    defer { try? handle.close() }
    let head = [UInt8]((try? handle.read(upToCount: 8 + 32 * 16)) ?? Data())
    func u32(_ at: Int) -> UInt64 { at + 4 <= head.count ? UInt64(head[at]) << 24 | UInt64(head[at + 1]) << 16 | UInt64(head[at + 2]) << 8 | UInt64(head[at + 3]) : 0 }
    let magic = u32(0)
    guard magic == 0xcafe_babe || magic == 0xcafe_babf else { return [] }
    let wide = magic == 0xcafe_babf
    let count = Int(min(u32(4), 16))
    return (0..<count).compactMap { index in
      let entry = 8 + index * (wide ? 32 : 20)
      let offset = wide ? u32(entry + 8) << 32 | u32(entry + 12) : u32(entry + 8)
      return offset == 0 ? nil : offset
    }
  }

  private static func cdhash(_ url: URL, attributes: [String: Any]) throws -> String {
    var code: SecStaticCode?
    guard SecStaticCodeCreateWithPathAndAttributes(url as CFURL, [], attributes as CFDictionary, &code) == errSecSuccess, let code else {
      throw Failure.sign("Unsigned: \(url.path)")
    }
    var info: CFDictionary?
    guard SecCodeCopySigningInformation(code, [], &info) == errSecSuccess,
          let unique = (info as? [String: Any])?[kSecCodeInfoUnique as String] as? Data else { throw Failure.sign("No cdhash: \(url.path)") }
    return unique.map { String(format: "%02x", $0) }.joined()
  }
}
