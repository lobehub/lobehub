import Foundation

/// A viewer app the helper made for another computer (its desktop) or one of its apps.
public struct ProxyAppInfo: Equatable, Sendable {
  public var url: URL
  /// Its own bundle identifier here, to tell whether it runs.
  public var identifier: String
  public var deviceId: String
  /// The remote app it stands for; nil for the computer's desktop viewer.
  public var bundleId: String?
  /// "Calculator" for "Calculator — innei-pc".
  public var appName: String?
}

/// Finds the viewer apps in ~/Applications/LobeHub Remote/<computer>/ by what their Info.plist says.
public enum ProxyAppScan {
  /// LOBEHUB_REMOTE_APPS moves it, as it moves where the helper makes them.
  public static var defaultRoot: URL {
    if let path = ProcessInfo.processInfo.environment["LOBEHUB_REMOTE_APPS"] { return URL(fileURLWithPath: path, isDirectory: true) }
    return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/LobeHub Remote", isDirectory: true)
  }

  public static func scan(root: URL = defaultRoot) -> [ProxyAppInfo] {
    let files = FileManager.default
    let folders = (try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
    return folders.flatMap { folder -> [ProxyAppInfo] in
      let apps = (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
      return apps.filter { $0.pathExtension == "app" }.compactMap(read)
    }
  }

  static func read(_ app: URL) -> ProxyAppInfo? {
    guard let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")) as? [String: Any],
          let identifier = info["CFBundleIdentifier"] as? String, let deviceId = info["LHRemoteDeviceId"] as? String else { return nil }
    let bundleId = info["LHRemoteBundleId"] as? String
    var appName: String?
    if bundleId != nil {
      let display = info["CFBundleDisplayName"] as? String ?? info["CFBundleName"] as? String ?? app.deletingPathExtension().lastPathComponent
      let suffix = (info["LHRemoteName"] as? String).map { " — " + $0 }
      appName = suffix.flatMap { display.hasSuffix($0) ? String(display.dropLast($0.count)) : nil } ?? display
    }
    return ProxyAppInfo(url: app, identifier: identifier, deviceId: deviceId, bundleId: bundleId, appName: appName)
  }
}
