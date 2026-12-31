import Foundation

/// One session LobeHub Remote's Recent list shows: a computer's desktop or one of its apps.
public struct RecentEntry: Codable, Equatable, Sendable {
  public var deviceId: String
  /// The computer's name when it was opened.
  public var name: String
  /// The remote app, for an app's own window; nil for the desktop.
  public var bundleId: String?
  public var appName: String?
  public var highPerformance: Bool
  public var at: Date

  public init(deviceId: String, name: String, bundleId: String? = nil, appName: String? = nil, highPerformance: Bool = false, at: Date = Date()) {
    self.deviceId = deviceId; self.name = name; self.bundleId = bundleId; self.appName = appName
    self.highPerformance = highPerformance; self.at = at
  }

  /// What a later session of the same kind replaces.
  var kind: String { "\(deviceId)|\(bundleId ?? "")|\(highPerformance)" }
}

/// How a computer was reached the last time it was shown: `lan`, `direct` or `relay`, and the round trip.
public struct LastConnection: Codable, Equatable, Sendable {
  public var route: String
  public var rttMs: Double?
  public init(route: String, rttMs: Double?) { self.route = route; self.rttMs = rttMs }
}

/// What the viewers leave for the home page: each computer's last picture and the recent sessions,
/// under ~/Library/Application Support/LobeHub Remote. Every viewer app writes here, so each write
/// reads the file again first.
public final class RemoteHistory: @unchecked Sendable {
  /// LOBEHUB_REMOTE_HISTORY moves it; a test run keeps it in a temporary folder, never the person's.
  public static let shared: RemoteHistory = {
    if let path = ProcessInfo.processInfo.environment["LOBEHUB_REMOTE_HISTORY"] { return RemoteHistory(root: URL(fileURLWithPath: path)) }
    let process = ProcessInfo.processInfo.processName
    if ["xctest", "swiftpm-testing-helper"].contains(process) || process.hasSuffix("PackageTests") {
      return RemoteHistory(root: FileManager.default.temporaryDirectory.appendingPathComponent("lh-remote-history-tests"))
    }
    return RemoteHistory()
  }()

  public let root: URL
  private let limit: Int
  private let lock = NSLock()

  public init(root: URL = RemoteHistory.defaultRoot, limit: Int = 100) {
    self.root = root
    self.limit = limit
  }

  public static var defaultRoot: URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("LobeHub Remote", isDirectory: true)
  }

  private var recentsFile: URL { root.appendingPathComponent("recents.json") }

  public func recents() -> [RecentEntry] {
    lock.withLock { read() }
  }

  public func record(_ entry: RecentEntry) {
    lock.withLock {
      var all = read().filter { $0.kind != entry.kind }
      all.append(entry)
      all.sort { $0.at > $1.at }
      write(Array(all.prefix(limit)))
    }
  }

  private var connectionsFile: URL { root.appendingPathComponent("connections.json") }

  public func connection(deviceId: String) -> LastConnection? {
    lock.withLock { readConnections()[deviceId] }
  }

  public func saveConnection(deviceId: String, route: String, rttMs: Double?) {
    lock.withLock {
      var all = readConnections()
      all[deviceId] = LastConnection(route: route, rttMs: rttMs)
      try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      if let data = try? JSONEncoder().encode(all) { try? data.write(to: connectionsFile, options: .atomic) }
    }
  }

  private func readConnections() -> [String: LastConnection] {
    guard let data = try? Data(contentsOf: connectionsFile) else { return [:] }
    return (try? JSONDecoder().decode([String: LastConnection].self, from: data)) ?? [:]
  }

  public func thumbnailURL(deviceId: String) -> URL? {
    let safe = deviceId.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) || "-_".unicodeScalars.contains($0) }
    guard safe, !deviceId.isEmpty else { return nil }
    return root.appendingPathComponent("thumbnails", isDirectory: true).appendingPathComponent(deviceId + ".jpg")
  }

  public func thumbnail(deviceId: String) -> Data? {
    thumbnailURL(deviceId: deviceId).flatMap { try? Data(contentsOf: $0) }
  }

  public func saveThumbnail(deviceId: String, jpeg: Data) {
    guard let url = thumbnailURL(deviceId: deviceId) else { return }
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? jpeg.write(to: url, options: .atomic)
  }

  private func read() -> [RecentEntry] {
    guard let data = try? Data(contentsOf: recentsFile) else { return [] }
    return ((try? JSONDecoder().decode([RecentEntry].self, from: data)) ?? []).sorted { $0.at > $1.at }
  }

  private func write(_ entries: [RecentEntry]) {
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    if let data = try? JSONEncoder().encode(entries) { try? data.write(to: recentsFile, options: .atomic) }
  }
}
