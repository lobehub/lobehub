import Foundation
import Testing
@testable import StreamHelper

private let root = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent()
  .appendingPathComponent("apps/desktop/src/main/modules/streaming/native/__fixtures__")

/// helper-protocol is what every publisher speaks; helper-protocol-mac what only this helper does (its consent panel).
private func fixtures(_ dir: String) -> [(String, Data)] {
  ["helper-protocol", "helper-protocol-mac"].flatMap { set in fixtures(set, dir) }
}

private func fixtures(_ set: String, _ dir: String) -> [(String, Data)] {
  let url = root.appendingPathComponent(set).appendingPathComponent(dir)
  return ((try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []).sorted().map {
    ($0, try! Data(contentsOf: url.appendingPathComponent($0)))
  }
}

private func object(_ data: Data) -> NSObject { try! JSONSerialization.jsonObject(with: data) as! NSObject }

@Test func appMessagesDecodeAndRoundTrip() throws {
  let all = fixtures("app-to-helper")
  #expect(all.count >= 9)
  for (name, data) in all {
    let message = try #require(try? JSONDecoder().decode(AppToHelper.self, from: data), "\(name)")
    #expect(object(try JSONEncoder().encode(message)) == object(data), "\(name)")
  }
}

@Test func helperMessagesEncodeExactlyAsTheAppExpects() throws {
  let all = fixtures("helper-to-app")
  #expect(all.count >= 5)
  for (name, data) in all {
    let message = try #require(try? JSONDecoder().decode(HelperToApp.self, from: data), "\(name)")
    #expect(object(try JSONEncoder().encode(message)) == object(data), "\(name)")
  }
}
