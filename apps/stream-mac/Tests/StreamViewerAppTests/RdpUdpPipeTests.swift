import Darwin
import Foundation
import Testing
@testable import StreamViewerApp

private final class Sent: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [Data] = []
  func add(_ data: Data) { lock.withLock { items.append(data) } }
  var all: [Data] { lock.withLock { items } }
}

private func waitUntil(_ condition: () -> Bool) async {
  for _ in 0..<200 where !condition() { try? await Task.sleep(nanoseconds: 10_000_000) }
}

@Test func rdpUdpIsOffOutOfTheBoxAndOnlyWithTheSwitchAndTheTrack() throws {
  let defaults = try #require(UserDefaults(suiteName: "rdp-udp-\(UUID().uuidString)"))
  #expect(!RdpUdpSetting.allowed(defaults))
  defaults.set(true, forKey: RdpUdpSetting.key)
  #expect(RdpUdpSetting.allowed(defaults))
  #expect(RdpUdpSetting.offers(allowed: true, trackOpen: true))
  #expect(!RdpUdpSetting.offers(allowed: true, trackOpen: false), "an older PC never opens the track")
  #expect(!RdpUdpSetting.offers(allowed: false, trackOpen: true), "the switch forces TCP")
}

@Test func onlyAShownConnectionTheUdpTunnelEndedComesBackOverTcp() {
  #expect(RdpUdpSetting.reconnectsOverTcp(endedByUdp: true, shown: true, cancelled: false))
  #expect(!RdpUdpSetting.reconnectsOverTcp(endedByUdp: false, shown: true, cancelled: false), "another end is not RDP-UDP's")
  #expect(!RdpUdpSetting.reconnectsOverTcp(endedByUdp: true, shown: false, cancelled: false), "never shown: the sign-in failed")
  #expect(!RdpUdpSetting.reconnectsOverTcp(endedByUdp: true, shown: true, cancelled: true))
}

@Test func whatThePcSendsOverRdpUdpCountsTowardsTheBitrateTheStatsShow() async throws {
  let pipe = try #require(RdpDatagramPipe(send: { _ in }))
  let client = pipe.takeClient()
  defer { close(client) }
  pipe.receive(Data(repeating: 1, count: 100))
  pipe.receive(Data(repeating: 2, count: 1160))
  pipe.receive(Data(repeating: 3, count: RdpDatagramPipe.maxDatagram + 1))
  await waitUntil { pipe.counts.fromPc == 2 }
  #expect(pipe.takeReceivedBytes() == 1260, "datagrams handed to FreeRDP; the over-size one never was")
  #expect(pipe.takeReceivedBytes() == 0, "taken once per second by the stats")
}

@Test func freeRdpsDatagramsReachTheTrackWholeAndTheTracksReachFreeRdp() async throws {
  let sent = Sent()
  let pipe = try #require(RdpDatagramPipe(send: sent.add))
  let client = pipe.takeClient()
  defer { close(client) }
  #expect(client >= 0)
  #expect(pipe.takeClient() == -1, "FreeRDP owns its end; it is handed over once")

  for datagram in [Data([1]), Data(repeating: 2, count: 1232), Data(repeating: 3, count: RdpDatagramPipe.maxDatagram + 1), Data([4, 4])] {
    _ = datagram.withUnsafeBytes { Darwin.send(client, $0.baseAddress, $0.count, 0) }
  }
  await waitUntil { sent.all.count >= 3 }
  #expect(sent.all == [Data([1]), Data(repeating: 2, count: 1232), Data([4, 4])], "boundaries kept, an over-size one dropped")

  #expect(pipe.counts.toPc == 3 && pipe.counts.dropped == 1)
  pipe.receive(Data([9, 8, 7]))
  pipe.receive(Data())
  var buffer = [UInt8](repeating: 0, count: 2048)
  var timeout = timeval(tv_sec: 2, tv_usec: 0)
  setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
  let n = recv(client, &buffer, buffer.count, 0)
  #expect(Array(buffer.prefix(max(n, 0))) == [9, 8, 7])
  await waitUntil { pipe.counts.fromPc == 1 }
  #expect(pipe.summary == "rdp-udp: 1 from the PC, 3 to the PC, 2 dropped")

  pipe.close()
  _ = Data([5]).withUnsafeBytes { Darwin.send(client, $0.baseAddress, $0.count, 0) }
  try await Task.sleep(nanoseconds: 100_000_000)
  #expect(sent.all.count == 3, "nothing after close")
}
