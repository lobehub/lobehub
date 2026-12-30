import Foundation
import Testing
@testable import StreamHelper

private let root = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent()
  .appendingPathComponent("apps/desktop/src/main/modules/streaming/native/__fixtures__")

private func fixtures(_ dir: String, set: String = "helper-protocol") -> [(String, Data)] {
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
  let mac = fixtures("helper-to-app", set: "helper-protocol-mac")
  #expect(!mac.isEmpty)
  let all = fixtures("helper-to-app") + mac
  #expect(all.count >= 5)
  for (name, data) in all {
    let message = try #require(try? JSONDecoder().decode(HelperToApp.self, from: data), "\(name)")
    #expect(object(try JSONEncoder().encode(message)) == object(data), "\(name)")
  }
}
