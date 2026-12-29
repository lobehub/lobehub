import Foundation
import Testing
@testable import StreamProtocol

/// The repository root, found from this file: apps/stream-mac/Tests/StreamProtocolTests/<file>.
let repoRoot = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent()

@Test func protocolVersionMatchesTypeScript() throws {
  let source = try String(
    contentsOf: repoRoot.appendingPathComponent("packages/electron-client-ipc/src/streaming/protocol.ts"),
    encoding: .utf8)
  let match = try #require(source.firstMatch(of: /STREAM_PROTOCOL_VERSION = (\d+);/))
  #expect(StreamProtocol.version == Int(match.1))
}
