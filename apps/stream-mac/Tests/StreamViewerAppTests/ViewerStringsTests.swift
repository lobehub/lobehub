import Foundation
import Testing
@testable import StreamViewerApp
import StreamLink

private func folder(_ files: [String: [String: String]]) throws -> URL {
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lh-strings-\(UUID().uuidString.prefix(6))")
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  for (locale, table) in files { try JSONEncoder().encode(table).write(to: dir.appendingPathComponent("\(locale).json")) }
  return dir
}

@Test func theViewerSaysWhatTheElectronViewerSaysInLobeHubsLanguage() throws {
  let strings = ViewerStrings(folder: try folder([
    "en-US": ["streaming.status.connecting": "Connecting to {{name}}…", "streaming.keys.home": "Home"],
    "zh-CN": ["streaming.status.connecting": "正在连接 {{name}}…"],
  ]))
  strings.use(locale: "zh-CN")
  #expect(strings.t("streaming.status.connecting", ["name": "Air"]) == "正在连接 Air…")
  // A key not translated yet falls back to English, an unknown one to itself.
  #expect(strings.t("streaming.keys.home") == "Home")
  #expect(strings.t("streaming.nope") == "streaming.nope")
}
