import AppKit
import Foundation
import Testing
@testable import StreamHelper
import StreamLink

private func temporary() -> URL {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("lh-proxy-\(UUID().uuidString.prefix(8))", isDirectory: true)
  try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  return url
}

/// A template like LobeHub Remote.app whose executable is a copy of nc, so a made app can connect to
/// a socket by itself; quarantined like a downloaded copy.
private func makeTemplate(in dir: URL, version: String) throws -> URL {
  let app = dir.appendingPathComponent("LobeHub Remote.app", isDirectory: true)
  try? FileManager.default.removeItem(at: app)
  let macos = app.appendingPathComponent("Contents/MacOS", isDirectory: true)
  try FileManager.default.createDirectory(at: macos, withIntermediateDirectories: true)
  try FileManager.default.copyItem(at: URL(fileURLWithPath: "/usr/bin/nc"), to: macos.appendingPathComponent("LobeHub Remote"))
  // The template's own icon (an Icon Composer Assets.car), as package-apps.sh makes it.
  let info: NSDictionary = ["CFBundleExecutable": "LobeHub Remote", "CFBundleIdentifier": "com.lobehub.remote",
                            "CFBundlePackageType": "APPL", "LHTemplateVersion": version,
                            "CFBundleIconName": "AppIcon", "CFBundleIconFile": "AppIcon"]
  info.write(to: app.appendingPathComponent("Contents/Info.plist"), atomically: true)
  let flag = Data("0081;00000000;Safari;".utf8)
  for path in [app.path, macos.appendingPathComponent("LobeHub Remote").path] {
    _ = flag.withUnsafeBytes { setxattr(path, "com.apple.quarantine", $0.baseAddress, flag.count, 0, 0) }
  }
  return app
}

private func iconPng(_ color: NSColor = .systemBlue) -> Data {
  let image = NSImage(size: NSSize(width: 256, height: 256), flipped: false) { rect in
    color.setFill()
    NSBezierPath(roundedRect: rect, xRadius: 50, yRadius: 50).fill()
    return true
  }
  let rep = NSBitmapImageRep(data: image.tiffRepresentation!)!
  return rep.representation(using: .png, properties: [:])!
}

private final class Decisions: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [Bool] = []
  func add(_ item: Bool) { lock.withLock { items.append(item) } }
  var all: [Bool] { lock.withLock { items } }
}

private func codeFlags(_ app: URL) -> String {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
  process.arguments = ["-d", "--verbose=2", app.path]
  let pipe = Pipe()
  process.standardError = pipe
  process.standardOutput = pipe
  try? process.run()
  let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
  process.waitUntilExit()
  return output.split(separator: "\n").first { $0.contains("flags=") }.map(String.init) ?? ""
}

private func hasQuarantine(_ path: String) -> Bool { getxattr(path, "com.apple.quarantine", nil, 0, 0, 0) >= 0 }

private func run(_ tool: String, _ args: [String]) throws -> Int32 {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: tool)
  process.arguments = args
  process.standardOutput = FileHandle.nullDevice
  process.standardError = FileHandle.nullDevice
  try process.run()
  process.waitUntilExit()
  return process.terminationStatus
}

@Test func aProxyAppIsNamedSignedUnquarantinedAndBadged() throws {
  let dir = temporary()
  defer { try? FileManager.default.removeItem(at: dir) }
  let template = try makeTemplate(in: dir, version: "1")
  let proxies = ProxyApps(template: template, root: dir.appendingPathComponent("Remote"), registry: dir.appendingPathComponent("proxy-apps.json"),
                          viewerSocket: "/tmp/viewer.sock")
  let spec = ProxyApps.Spec(deviceId: "D3V1CE-studio-42", macName: "Studio", bundleId: "com.apple.dt.Xcode", appName: "Xcode", icon: iconPng())
  let app = try proxies.ensure(spec)

  #expect(app.path.hasSuffix("Remote/Studio/Xcode — Studio.app"))
  let info = try #require(NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")) as? [String: Any])
  #expect(info["CFBundleIdentifier"] as? String == "com.lobehub.remote.d3v1cestudio.com.apple.dt.Xcode")
  #expect(info["CFBundleDisplayName"] as? String == "Xcode — Studio")
  #expect(info["LHRemoteDeviceId"] as? String == "D3V1CE-studio-42")
  #expect(info["LHRemoteBundleId"] as? String == "com.apple.dt.Xcode")
  #expect(info["LHViewerSocket"] as? String == "/tmp/viewer.sock")
  #expect(info["CFBundleIconFile"] as? String == "AppIcon")
  // The badged remote icon, not the template's Assets.car icon that macOS would otherwise prefer.
  #expect(info["CFBundleIconName"] == nil)
  let icon = try #require(NSImage(contentsOf: app.appendingPathComponent("Contents/Resources/AppIcon.icns")))
  #expect(icon.representations.map(\.pixelsWide).max() ?? 0 >= 512)
  #expect(!hasQuarantine(app.path) && !hasQuarantine(app.appendingPathComponent("Contents/MacOS/LobeHub Remote").path))
  #expect(try run("/usr/bin/codesign", ["--verify", "--strict", "--deep", app.path]) == 0)
  // With the hardened runtime: nothing can be injected into it (DYLD_INSERT_LIBRARIES) under its cdhash.
  #expect(codeFlags(app).contains("runtime"))
  #expect(Set(proxies.cdhashes) == Set(try ProxyApps.cdhashes(app)) && proxies.cdhashes.count == 3) // nc has three slices

  // The same icon again keeps it; a new one makes it again.
  let made = try FileManager.default.attributesOfItem(atPath: app.appendingPathComponent("Contents/Info.plist").path)[.modificationDate] as? Date
  try proxies.ensure(spec)
  #expect(try FileManager.default.attributesOfItem(atPath: app.appendingPathComponent("Contents/Info.plist").path)[.modificationDate] as? Date == made)
  var recolored = spec
  recolored.icon = iconPng(.systemRed)
  try proxies.ensure(recolored)
  #expect(try FileManager.default.attributesOfItem(atPath: app.appendingPathComponent("Contents/Info.plist").path)[.modificationDate] as? Date != made)

  // The Mac's own viewer is named for the Mac.
  let screen = try proxies.ensure(.init(deviceId: "D3V1CE-studio-42", macName: "Studio"))
  #expect(screen.path.hasSuffix("Remote/Studio/Studio.app"))
  #expect((NSDictionary(contentsOf: screen.appendingPathComponent("Contents/Info.plist"))?["CFBundleIdentifier"] as? String) == "com.lobehub.remote.d3v1cestudio")
}

@Test func twoMacsOfTheSameNameEachKeepTheirOwnViewerApp() throws {
  let dir = temporary()
  defer { try? FileManager.default.removeItem(at: dir) }
  let template = try makeTemplate(in: dir, version: "1")
  let apps = ProxyApps(template: template, root: dir.appendingPathComponent("Remote"), registry: dir.appendingPathComponent("proxy-apps.json"),
                       viewerSocket: "/tmp/v.sock")
  let first = try apps.ensure(.init(deviceId: "device-one", macName: "MacBook Pro"))
  let second = try apps.ensure(.init(deviceId: "device-two", macName: "MacBook Pro"))
  #expect(first != second)
  // Each is its own Mac's, opening the first again leaves it as it was.
  #expect(try apps.ensure(.init(deviceId: "device-one", macName: "MacBook Pro")) == first)
  #expect(try apps.ensure(.init(deviceId: "device-two", macName: "MacBook Pro")) == second)
  #expect((NSDictionary(contentsOf: first.appendingPathComponent("Contents/Info.plist"))?["CFBundleIdentifier"] as? String)
    == "com.lobehub.remote.deviceone")
  #expect(apps.cdhashes.count >= 2)
}

@Test func afterAnUpdateTheViewerAppsNotOpenAreMadeAgainKeepingTheirNameAndIcon() throws {
  let dir = temporary()
  defer { try? FileManager.default.removeItem(at: dir) }
  let registry = dir.appendingPathComponent("proxy-apps.json")
  var template = try makeTemplate(in: dir, version: "1")
  let root = dir.appendingPathComponent("Remote")
  let before = ProxyApps(template: template, root: root, registry: registry, viewerSocket: "/tmp/v.sock")
  let xcode = try before.ensure(.init(deviceId: "air", macName: "Air", bundleId: "com.apple.dt.Xcode", appName: "Xcode", icon: iconPng()))
  let mac = try before.ensure(.init(deviceId: "air", macName: "Air"))

  // LobeHub was updated; the Mac's own viewer is open, Xcode's is not.
  template = try makeTemplate(in: dir, version: "2")
  let after = ProxyApps(template: template, root: root, registry: registry, viewerSocket: "/tmp/v.sock")
  after.refreshStale(isRunning: { $0 == "com.lobehub.remote.air" })
  let info = NSDictionary(contentsOf: xcode.appendingPathComponent("Contents/Info.plist"))
  #expect(info?["LHTemplateVersion"] as? String == "2")
  #expect(info?["CFBundleDisplayName"] as? String == "Xcode — Air")
  #expect(info?["LHRemoteBundleId"] as? String == "com.apple.dt.Xcode")
  #expect(FileManager.default.fileExists(atPath: xcode.appendingPathComponent("Contents/Resources/AppIcon.icns").path))
  #expect(try run("/usr/bin/codesign", ["--verify", "--strict", xcode.path]) == 0)
  // The open one waits for its next open from LobeHub.
  #expect(NSDictionary(contentsOf: mac.appendingPathComponent("Contents/Info.plist"))?["LHTemplateVersion"] as? String == "1")
}

@Test func aViewerAppKnowsWhichLobeHubToStart() throws {
  let dir = temporary()
  defer { try? FileManager.default.removeItem(at: dir) }
  let helpers = dir.appendingPathComponent("LobeHub.app/Contents/Helpers", isDirectory: true)
  try FileManager.default.createDirectory(at: helpers, withIntermediateDirectories: true)
  let template = try makeTemplate(in: helpers, version: "1")
  let apps = ProxyApps(template: template, root: dir.appendingPathComponent("Remote"), registry: dir.appendingPathComponent("r.json"),
                       viewerSocket: "/tmp/v.sock")
  let app = try apps.ensure(.init(deviceId: "air", macName: "Air"))
  #expect(NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist"))?["LHHostApp"] as? String
    == dir.appendingPathComponent("LobeHub.app").path)
}

@Test func aProxyAppIsMadeAgainOnlyWhenTheTemplateChanges() throws {
  let dir = temporary()
  defer { try? FileManager.default.removeItem(at: dir) }
  let registry = dir.appendingPathComponent("proxy-apps.json")
  var template = try makeTemplate(in: dir, version: "1")
  let spec = ProxyApps.Spec(deviceId: "air", macName: "Air")
  let first = ProxyApps(template: template, root: dir.appendingPathComponent("Remote"), registry: registry, viewerSocket: "/tmp/v.sock")
  let app = try first.ensure(spec)
  let made = try FileManager.default.attributesOfItem(atPath: app.appendingPathComponent("Contents/Info.plist").path)[.modificationDate] as? Date

  // A later helper launch with the same template keeps it.
  let again = ProxyApps(template: template, root: dir.appendingPathComponent("Remote"), registry: registry, viewerSocket: "/tmp/v.sock")
  #expect(again.cdhashes == first.cdhashes)
  try again.ensure(spec)
  let kept = try FileManager.default.attributesOfItem(atPath: app.appendingPathComponent("Contents/Info.plist").path)[.modificationDate] as? Date
  #expect(kept == made)

  // LobeHub updated its template: made again from the new one.
  template = try makeTemplate(in: dir, version: "2")
  let updated = ProxyApps(template: template, root: dir.appendingPathComponent("Remote"), registry: registry, viewerSocket: "/tmp/v.sock")
  try updated.ensure(spec)
  #expect((NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist"))?["LHTemplateVersion"] as? String) == "2")
  #expect(try run("/usr/bin/codesign", ["--verify", "--strict", app.path]) == 0)
}

@Test func theViewerSocketAdmitsAProxyAppByItsCdhashAndNothingElseAdHoc() async throws {
  let dir = temporary()
  defer { try? FileManager.default.removeItem(at: dir) }
  let proxies = ProxyApps(template: try makeTemplate(in: dir, version: "1"), root: dir.appendingPathComponent("Remote"),
                          registry: dir.appendingPathComponent("proxy-apps.json"), viewerSocket: "/tmp/v.sock")
  let app = try proxies.ensure(.init(deviceId: "air", macName: "Air"))
  // Another ad-hoc program: the same nc, signed here but never recorded.
  let stranger = dir.appendingPathComponent("stranger")
  try FileManager.default.copyItem(at: URL(fileURLWithPath: "/usr/bin/nc"), to: stranger)
  #expect(try run("/usr/bin/codesign", ["--force", "--sign", "-", stranger.path]) == 0)

  let check = PeerCheck.team("ZZZZZZZZZZ")
  let decisions = Decisions()
  let path = NSTemporaryDirectory() + "lh-pc-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: DispatchQueue(label: "pc"), admit: { fd in
    let allowed = check.allows(socket: fd, cdhashes: proxies.cdhashes)
    decisions.add(allowed)
    return allowed
  }) { _ in }
  defer { server.close() }

  func connect(_ executable: URL) throws -> Process {
    let process = Process()
    process.executableURL = executable
    process.arguments = ["-U", path]
    process.standardInput = Pipe()
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    return process
  }
  let proxy = try connect(app.appendingPathComponent("Contents/MacOS/LobeHub Remote"))
  defer { proxy.terminate() }
  try await eventually(5) { decisions.all.count == 1 }
  let other = try connect(stranger)
  defer { other.terminate() }
  try await eventually(5) { decisions.all.count == 2 }
  #expect(decisions.all == [true, false])
}
