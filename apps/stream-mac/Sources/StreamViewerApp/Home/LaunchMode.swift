import Foundation

/// What a LobeHub Remote process is: the home page (the app inside LobeHub.app, or --home), a
/// computer's desktop viewer, or the viewer app of one of its apps. Generated viewer apps carry
/// LHRemoteDeviceId (and LHRemoteBundleId) in Info.plist; development runs pass --device / --bundle.
public enum LaunchMode: Equatable, Sendable {
  case home
  case desktop(deviceId: String)
  case app(deviceId: String, bundleId: String)

  public static func resolve(arguments: [String], info: [String: Any]) -> LaunchMode {
    func value(_ flag: String, _ key: String) -> String? {
      if let index = arguments.firstIndex(of: flag), index + 1 < arguments.count { return arguments[index + 1] }
      return info[key] as? String
    }
    guard !arguments.contains("--home"), let deviceId = value("--device", "LHRemoteDeviceId"), !deviceId.isEmpty else { return .home }
    if let bundleId = value("--bundle", "LHRemoteBundleId") { return .app(deviceId: deviceId, bundleId: bundleId) }
    return .desktop(deviceId: deviceId)
  }
}
