import Foundation
import Testing
@testable import StreamProtocol

/// The fixtures the TypeScript side tests too (packages/electron-client-ipc/src/streaming/__fixtures__/protocol).
private let fixtureRoot = repoRoot.appendingPathComponent(
  "packages/electron-client-ipc/src/streaming/__fixtures__/protocol")

private func fixtures(_ dir: String) -> [(String, Data)] {
  let url = fixtureRoot.appendingPathComponent(dir)
  let names = (try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []
  return names.filter { $0.hasSuffix(".json") }.sorted().map {
    ($0, try! Data(contentsOf: url.appendingPathComponent($0)))
  }
}

private func jsonObject(_ data: Data) -> NSObject {
  try! JSONSerialization.jsonObject(with: data) as! NSObject
}

private func decode(_ kind: String, _ data: Data) -> Data? {
  switch kind {
  case "control": return StreamProtocol.parseControl(data).map { StreamProtocol.encode($0) }
  case "input": return StreamProtocol.parseInput(data).map { StreamProtocol.encode($0) }
  default: return StreamProtocol.parseStats(data).map { StreamProtocol.encode($0) }
  }
}

@Test(arguments: ["control", "input", "stats"])
func validFixturesRoundTrip(kind: String) {
  let all = fixtures(kind)
  #expect(!all.isEmpty)
  for (name, data) in all {
    let encoded = decode(kind, data)
    #expect(encoded != nil, "\(kind)/\(name) did not parse")
    if let encoded { #expect(jsonObject(encoded) == jsonObject(data), "\(kind)/\(name) changed on round trip") }
  }
}

@Test(arguments: ["control", "input", "stats"])
func invalidFixturesAreRejected(kind: String) {
  let all = fixtures("invalid/" + kind)
  #expect(!all.isEmpty)
  for (name, data) in all {
    #expect(decode(kind, data) == nil, "invalid/\(kind)/\(name) was accepted")
  }
}

@Test func garbageIsIgnored() {
  #expect(StreamProtocol.parseControl(Data("not json".utf8)) == nil)
  #expect(StreamProtocol.parseInput(Data("[]".utf8)) == nil)
}
