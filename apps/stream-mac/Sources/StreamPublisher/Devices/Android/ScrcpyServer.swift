import CryptoKit
import Foundation

/// The scrcpy server jar (Apache-2.0) pushed to a phone (android/scrcpyServer.ts): the helper's
/// bundled copy, a verified cached one, or a download checked against the pinned digest, so a
/// tampered or truncated file never reaches a device.
public enum ScrcpyServer {
  public static let version = "5.1"
  static let sha256 = "7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739"
  static let file = "scrcpy-server-v\(version)"
  static let urls = [
    "https://chat-cloud.lobeobjects.space/dc/ops-assets/archives/scrcpy/\(file).zip",
    "https://github.com/Genymobile/scrcpy/releases/download/v\(version)/\(file)",
  ]

  static func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

  static func verified(_ url: URL, expected: String = sha256) -> URL? {
    guard let data = try? Data(contentsOf: url), digest(data) == expected else { return nil }
    return url
  }

  static var cacheDirectory: URL {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("LobeHub Stream")
  }

  struct Unavailable: Error, CustomStringConvertible { var description: String }

  /// A plain file adb can push.
  static func ensure(bundled: URL? = Bundle.main.resourceURL?.appendingPathComponent(file), cache: URL = cacheDirectory,
                     expected: String = sha256, download: (URL) throws -> Data = { try Data(contentsOf: $0) },
                     urls: [String] = urls) throws -> URL {
    let cached = cache.appendingPathComponent(file)
    if let hit = verified(cached, expected: expected) { return hit }
    if let bundled, let hit = verified(bundled, expected: expected) { return hit }
    var failures: [String] = []
    for address in urls {
      guard let url = URL(string: address) else { continue }
      do {
        let data = try download(url)
        guard digest(data) == expected else { failures.append("\(url.host ?? address): checksum mismatch"); continue }
        try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
        let partial = cache.appendingPathComponent("\(file).\(getpid()).partial")
        try data.write(to: partial)
        _ = try? FileManager.default.removeItem(at: cached)
        try FileManager.default.moveItem(at: partial, to: cached)
        return cached
      } catch {
        failures.append("\(url.host ?? address): \(error.localizedDescription)")
      }
    }
    throw Unavailable(description: "Could not get the Android streaming helper (\(failures.joined(separator: "; "))).")
  }
}
