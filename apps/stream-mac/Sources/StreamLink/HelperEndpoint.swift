import CryptoKit
import Foundation

/// Where a LobeHub's streaming helper listens for viewer apps, left for LobeHub Remote: the viewer
/// apps the helper makes carry the path in Info.plist, but the Remote app inside LobeHub.app is the
/// template they are made from, and the path depends on LobeHub's data folder. One file per LobeHub
/// (by where it is installed), so LobeHub and LobeHub Canary each find their own.
public enum HelperEndpoint {
  public static var defaultRoot: URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("LobeHub Remote/helpers", isDirectory: true)
  }

  /// The LobeHub app around a helper app in its Contents/Helpers; nil for a binary outside one.
  public static func host(of helperApp: URL) -> URL? {
    let host = helperApp.standardizedFileURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    guard helperApp.pathExtension == "app", host.pathExtension == "app" else { return nil }
    return host
  }

  public static func write(viewerSocket: String, host: URL, root: URL = defaultRoot) {
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let record = ["viewerSocket": viewerSocket, "host": host.standardizedFileURL.path]
    if let data = try? JSONSerialization.data(withJSONObject: record) { try? data.write(to: file(host, root), options: .atomic) }
  }

  public static func read(host: URL, root: URL = defaultRoot) -> String? {
    guard let data = try? Data(contentsOf: file(host, root)),
          let record = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return nil }
    return record["viewerSocket"]
  }

  private static func file(_ host: URL, _ root: URL) -> URL {
    let path = host.standardizedFileURL.path
    let key = SHA256.hash(data: Data(path.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    return root.appendingPathComponent("\(key).json")
  }
}
