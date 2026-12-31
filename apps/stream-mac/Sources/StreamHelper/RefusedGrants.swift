import Foundation

/// Grants whose guest the person at this Mac disconnected, kept in a file so that a helper started
/// anew (an update, a crash) still turns them away. Used on one queue.
final class RefusedGrants {
  /// No grant to a screen outlives a day (device.decideDeviceStream); the second covers a clock set back.
  static let keptMilliseconds: Double = 48 * 60 * 60 * 1000

  /// nil keeps them in memory only.
  private let file: URL?
  /// By grant, when it was refused (milliseconds since 1970).
  private var refused: [String: Double] = [:]

  init(file: URL?) { self.file = file }

  /// False when it could not be saved; it is refused for as long as this runs all the same.
  func add(_ grantId: String, now: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
    load(now: now)
    refused[grantId] = now
    guard let file else { return true }
    do {
      try JSONEncoder().encode(refused).write(to: file, options: .atomic)
      return true
    } catch {
      return false
    }
  }

  func contains(_ grantId: String, now: Double = Date().timeIntervalSince1970 * 1000) -> Bool {
    load(now: now)
    return refused[grantId] != nil
  }

  /// Read each time: the helper this one replaced may have written since.
  private func load(now: Double) {
    if let file, let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode([String: Double].self, from: data) {
      refused.merge(saved) { mine, _ in mine }
    }
    refused = refused.filter { $0.value + Self.keptMilliseconds >= now }
  }
}
