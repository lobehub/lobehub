import Foundation
import StreamLink
import Testing

@Test func theHelperLeavesItsViewerSocketForItsLobeHub() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("lh-endpoint-\(UUID().uuidString)")
  let host = URL(fileURLWithPath: "/Applications/LobeHub.app")
  let other = URL(fileURLWithPath: "/Applications/LobeHub Canary.app")
  HelperEndpoint.write(viewerSocket: "/tmp/a/viewer.sock", host: host, root: root)
  #expect(HelperEndpoint.read(host: host, root: root) == "/tmp/a/viewer.sock")
  #expect(HelperEndpoint.read(host: other, root: root) == nil)
  // The same LobeHub however its path is written.
  #expect(HelperEndpoint.read(host: URL(fileURLWithPath: "/Applications/LobeHub.app/"), root: root) == "/tmp/a/viewer.sock")
}

@Test func theHostIsTheAppAroundAHelperApp() {
  #expect(HelperEndpoint.host(of: URL(fileURLWithPath: "/Applications/LobeHub.app/Contents/Helpers/LobeHub Remote.app"))?.path
    == "/Applications/LobeHub.app")
  #expect(HelperEndpoint.host(of: URL(fileURLWithPath: "/tmp/build/LobeHubRemote")) == nil)
}
