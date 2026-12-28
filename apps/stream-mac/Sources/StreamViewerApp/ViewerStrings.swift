import Foundation

/// The viewer's copy, read from the same `device.json` the Electron viewer uses (bundled into the
/// app by package-apps.sh), so both say the same thing in every language LobeHub ships. The
/// language is LobeHub's (`--locale` from the app), else the first of the Mac's that LobeHub has.
public final class ViewerStrings: @unchecked Sendable {
  public static let shared = ViewerStrings()

  private let lock = NSLock()
  private var table: [String: String]?
  private var fallback: [String: String]?
  public private(set) var locale: String?

  private let folder: URL?

  init(folder: URL? = Bundle.main.resourceURL?.appendingPathComponent("locales")) { self.folder = folder }

  /// The locale LobeHub uses (`zh-CN`, `en-US`…); kept for apps the Dock or Spotlight open later.
  public func use(locale: String?) {
    lock.withLock {
      self.locale = locale
      table = nil
    }
    if let locale { UserDefaults.standard.set(locale, forKey: Self.localeKey) }
  }

  static let localeKey = "LHLocale"

  /// The copy for `key` with `{{name}}` placeholders filled; the English copy, then the key, when missing.
  public func t(_ key: String, _ values: [String: String] = [:]) -> String {
    let (table, fallback) = lock.withLock { () -> ([String: String], [String: String]) in
      if self.table == nil { load() }
      return (self.table ?? [:], self.fallback ?? [:])
    }
    var text = table[key] ?? fallback[key] ?? key
    for (name, value) in values { text = text.replacingOccurrences(of: "{{\(name)}}", with: value) }
    return text
  }

  private func load() {
    fallback = read("en-US")
    let chosen = locale ?? UserDefaults.standard.string(forKey: Self.localeKey) ?? matchPreferred()
    table = chosen.flatMap(read) ?? fallback
  }

  private func read(_ locale: String) -> [String: String]? {
    guard let url = folder?.appendingPathComponent("\(locale).json"), let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode([String: String].self, from: data)
  }

  /// The Mac's first language that LobeHub ships: zh-Hans-CN → zh-CN, ja-JP → ja-JP, de → de-DE.
  private func matchPreferred() -> String? {
    guard let folder, let files = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return nil }
    let available = files.filter { $0.hasSuffix(".json") }.map { String($0.dropLast(5)) }
    for preferred in Locale.preferredLanguages {
      let parts = preferred.split(separator: "-").map(String.init)
      guard let language = parts.first else { continue }
      if language == "zh" {
        let traditional = parts.contains("Hant") || parts.contains("TW") || parts.contains("HK")
        let pick = traditional ? "zh-TW" : "zh-CN"
        if available.contains(pick) { return pick }
        continue
      }
      if available.contains(preferred) { return preferred }
      if let match = available.first(where: { $0.split(separator: "-").first.map(String.init) == language }) { return match }
    }
    return nil
  }
}

/// Shorthand for `ViewerStrings.shared.t`.
func T(_ key: String, _ values: [String: String] = [:]) -> String { ViewerStrings.shared.t(key, values) }
