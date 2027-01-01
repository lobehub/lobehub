import AppKit
import StreamLink
import Testing
@testable import StreamViewerApp

private final class Outbound: @unchecked Sendable {
  private let lock = NSLock()
  private var pending: [Data] = []

  func send(_ data: Data) { lock.withLock { pending.append(data) } }

  func next() async throws -> Data {
    for _ in 0..<200 {
      if let frame = lock.withLock({ pending.isEmpty ? nil : pending.removeFirst() }) { return frame }
      try await Task.sleep(for: .milliseconds(10))
    }
    throw Timeout()
  }

  struct Timeout: Error {}
}

@Test func rdpCarriesBinaryDataAcrossFragmentedIPCAndIgnoresOldSessions() async throws {
  let outbound = Outbound()
  let pipe = try #require(RdpPipe(send: outbound.send))
  defer { pipe.close() }
  pipe.open()
  let open = try await outbound.next()
  let id = open.dropFirst()
  var stale = Data([5]) + id
  stale[4] ^= 1
  pipe.receive(stale)
  pipe.receive(Data([2]) + id)
  let payload = Data([0, 255, 0, 42])
  var wire = ViewerLinkFrame.rdp(Data([3]) + id + payload).encoded()
  let last = wire.removeLast()
  #expect(try ViewerLinkFrame.take(from: &wire) == nil)
  wire.append(last)
  guard case let .rdp(packet) = try ViewerLinkFrame.take(from: &wire) else {
    Issue.record("Lost the tunnel frame")
    return
  }
  pipe.receive(packet)
  #expect(try await outbound.next() == Data([4]) + id)
  #expect(pipe.takeReceivedBytes() == payload.count)
  #expect(pipe.takeReceivedBytes() == 0)
  var bytes = [UInt8](repeating: 0, count: payload.count)
  #expect(recv(pipe.client, &bytes, payload.count, MSG_DONTWAIT) == payload.count)
  #expect(Data(bytes) == payload)
  #expect(Darwin.write(pipe.client, bytes, payload.count) == payload.count)
  #expect(try await outbound.next() == Data([3]) + id + payload)
  pipe.receive(Data([4]) + id)
  // Extra credit would allow the sender to overrun the receive window.
  pipe.receive(Data([4]) + id)
  #expect(try await outbound.next() == Data([5]) + id)
}

@Test func embeddedFreeRdpNegotiatesOnlyAfterReadyAndCanCancelDuringLogin() async throws {
  let outbound = Outbound()
  let client = try #require(RdpClient(send: outbound.send))
  defer { client.stop() }
  let login = RdpLogin(account: "ACME\\viewer", password: UUID().uuidString, drive: nil, folder: nil, clipboard: false, udp: false,
                       layout: RdpDisplay.initial(screen: CGSize(width: 1024, height: 768), backing: 1, scale: .sharp))
  #expect(login.credentials.domain == "ACME")
  #expect(login.credentials.user == "viewer")
  client.start(login)
  let open = try await outbound.next()
  #expect(open.first == 1 && open.count == 5)
  client.pipe.receive(Data([2]) + open.dropFirst())
  let request = try await outbound.next()
  #expect(request.starts(with: Data([3]) + open.dropFirst()))
  // A TPKT with an X.224 connection request, before the server has supplied a certificate.
  #expect(request.dropFirst(5).starts(with: [3, 0]))
  #expect(request.range(of: Data(login.password.utf8)) == nil)
  client.stop()
  #expect(try await outbound.next() == Data([5]) + open.dropFirst())
}

@MainActor @Test func rdpUsesTheRemotePictureForInputAndRestoresDesktopControls() throws {
  let view = RemoteView(frame: CGRect(x: 0, y: 0, width: 200, height: 100))
  let image = try #require(CGContext(data: nil, width: 640, height: 480, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)?.makeImage())
  var toolbar = ViewerToolbarState()
  toolbar.windowsHost = true
  toolbar.source = .display
  toolbar.sources = .init(quality: true)
  toolbar.rdpAvailable = true
  #expect(toolbar.item(.quality)?.enabled == true)
  toolbar.rdpActive = true
  view.showRdp(image)
  #expect(view.mapper.normalized(CGPoint(x: 10, y: 50), clamp: false) == nil)
  #expect(view.mapper.normalized(CGPoint(x: 100, y: 50)) == CGPoint(x: 0.5, y: 0.5))
  #expect(toolbar.item(.quality) == nil)
  view.showRdp(nil)
  toolbar.rdpActive = false
  #expect(toolbar.item(.quality)?.enabled == true)
  #expect(toolbar.windowPicker == .hidden)
}
