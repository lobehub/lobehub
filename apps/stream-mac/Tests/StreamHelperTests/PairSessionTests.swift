import Foundation
import StreamLink
import StreamPublisher
import StreamProtocol
import Testing
@testable import StreamHelper

/// A viewer that only pairs: the person at this Mac is asked with the digits, the viewer gets its
/// credential, and nothing is listed or streamed, whatever it sends next.
@Test func aViewerThatOnlyPairsIsAskedToPairAndSeesNothing() async throws {
  final class Asked: @unchecked Sendable {
    private let lock = NSLock()
    private var names: [String] = []
    func add(_ name: String) { lock.withLock { names.append(name) } }
    var all: [String] { lock.withLock { names } }
  }
  let asked = Asked()
  let kept = Asked()
  let relay = FakeRelay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: true) }, openInput: { _ in nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
  sessions.requestPairConsent = { _, viewerName, _, showCode in
    asked.add(viewerName)
    showCode()
    return ConsentResult(granted: true, credential: "paired-credential")
  }
  // The viewer end keeps the credential for the app, never passing it to its viewer apps.
  viewers.onCredential = { peer, credential in kept.add("\(peer) \(credential)") }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-v-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "pair.viewer")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()
  defer { app.close() }
  func controls() -> [ControlMessage] {
    received.messages.compactMap { message in
      guard message.type == "control", let data = message.message?.data else { return nil }
      return StreamProtocol.parseControl(data)
    }
  }
  app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"hello","protocol":1,"purpose":"pair","viewerName":"Studio","decoders":{"h264":true,"hevc":true}}"#.utf8))).frame())
  try await eventually(10) { !kept.all.isEmpty }
  // A select after pairing is ignored: nothing opens, nothing is refused.
  app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(#"{"type":"select","source":{"kind":"display","displayId":1}}"#.utf8))).frame())
  try await Task.sleep(for: .milliseconds(500))
  let seen = controls()
  #expect(asked.all == ["Studio"])
  #expect(seen.contains { if case let .consent(c) = $0 { c.state == .confirmCode } else { false } })
  #expect(seen.contains { if case let .consent(c) = $0 { c.state == .granted } else { false } })
  #expect(kept.all == ["air paired-credential"])
  #expect(!seen.contains { if case .sources = $0 { true } else { false } })
  #expect(!seen.contains { if case .selected = $0 { true } else { false } })
  #expect(!seen.contains { if case .error = $0 { true } else { false } })
}
