import Foundation
import Testing
@testable import StreamViewerApp

private func tempRoot() -> URL {
  FileManager.default.temporaryDirectory.appendingPathComponent("lh-history-\(UUID().uuidString)", isDirectory: true)
}

private func entry(_ device: String, _ at: TimeInterval, app: String? = nil, hp: Bool = false) -> RecentEntry {
  RecentEntry(deviceId: device, name: device, bundleId: app.map { "com.x.\($0)" }, appName: app, highPerformance: hp,
              at: Date(timeIntervalSince1970: at))
}

@Test func recentsComeNewestFirst() {
  let history = RemoteHistory(root: tempRoot())
  history.record(entry("pc", 10))
  history.record(entry("studio", 30, app: "Terminal"))
  history.record(entry("pc", 20, hp: true))
  #expect(history.recents().map(\.at.timeIntervalSince1970) == [30, 20, 10])
  #expect(history.recents().first?.appName == "Terminal")
  #expect(history.recents()[1].highPerformance)
}

@Test func theSameSessionKindReplacesItsOlderEntry() {
  let history = RemoteHistory(root: tempRoot())
  history.record(entry("pc", 10))
  history.record(entry("pc", 20))
  history.record(entry("pc", 30, hp: true))
  #expect(history.recents().count == 2)
  #expect(history.recents().map(\.highPerformance) == [true, false])
}

@Test func recentsAreCapped() {
  let history = RemoteHistory(root: tempRoot(), limit: 3)
  for index in 0..<5 { history.record(entry("pc\(index)", TimeInterval(index))) }
  #expect(history.recents().map(\.deviceId) == ["pc4", "pc3", "pc2"])
}

@Test func aBrokenFileIsNoHistory() throws {
  let root = tempRoot()
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  try Data("not json".utf8).write(to: root.appendingPathComponent("recents.json"))
  let history = RemoteHistory(root: root)
  #expect(history.recents().isEmpty)
  history.record(entry("pc", 1))
  #expect(history.recents().count == 1)
}

@Test func thumbnailsRoundTrip() throws {
  let history = RemoteHistory(root: tempRoot())
  #expect(history.thumbnail(deviceId: "pc") == nil)
  history.saveThumbnail(deviceId: "pc", jpeg: Data([0xFF, 0xD8, 0xFF]))
  #expect(history.thumbnail(deviceId: "pc") == Data([0xFF, 0xD8, 0xFF]))
  // Ids are not paths.
  history.saveThumbnail(deviceId: "../evil", jpeg: Data([1]))
  #expect(!FileManager.default.fileExists(atPath: history.root.deletingLastPathComponent().appendingPathComponent("evil.jpg").path))
}

@Test func theLastConnectionIsKeptPerComputer() {
  let history = RemoteHistory(root: tempRoot())
  #expect(history.connection(deviceId: "pc") == nil)
  history.saveConnection(deviceId: "pc", route: "lan", rttMs: 1.4)
  history.saveConnection(deviceId: "studio", route: "relay", rttMs: 48)
  history.saveConnection(deviceId: "pc", route: "direct", rttMs: 12)
  #expect(history.connection(deviceId: "pc") == LastConnection(route: "direct", rttMs: 12))
  #expect(history.connection(deviceId: "studio")?.route == "relay")
}
