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

@Test func rdpUdpIsOnForAPcUntilItsSignInBoxIsUnticked() throws {
  let defaults = try #require(UserDefaults(suiteName: "rdp-udp-\(UUID().uuidString)"))
  let pc = RdpUdpPreference(defaults: defaults, deviceId: "pc-1")
  #expect(pc.read(), "ticked out of the box")
  pc.write(false)
  #expect(!pc.read())
  #expect(RdpUdpPreference(defaults: defaults, deviceId: "pc-2").read(), "kept per PC")
  pc.write(true)
  #expect(pc.read())
  #expect(RdpUdpSetting.offers(allowed: true, trackOpen: true))
  #expect(!RdpUdpSetting.offers(allowed: true, trackOpen: false), "an older PC never opens the track")
  #expect(!RdpUdpSetting.offers(allowed: false, trackOpen: true), "the switch forces TCP")
}

@Test func onlyAShownConnectionTheUdpTunnelEndedComesBackOverTcp() {
  let now = Date()
  func after(udp: Bool, shown: Bool = true, cancelled: Bool = false) -> RdpRecovery {
    RdpRecovery.after(endedByUdp: udp, failure: 0, shown: shown, cancelled: cancelled, resumes: [], now: now)
  }
  #expect(after(udp: true) == .overTcp)
  #expect(after(udp: false) == .none, "another end is not RDP-UDP's")
  #expect(after(udp: true, shown: false) == .none, "never shown: the sign-in failed")
  #expect(after(udp: true, cancelled: true) == .none)
}

@Test func aSessionWindowsDisplayDriverEndedComesBackAtMostTwiceAMinute() {
  let now = Date()
  func after(failure: UInt32 = RdpRecovery.driverFailure, shown: Bool = true, cancelled: Bool = false, resumes: [TimeInterval] = []) -> RdpRecovery {
    RdpRecovery.after(endedByUdp: false, failure: failure, shown: shown, cancelled: cancelled,
                      resumes: resumes.map { now.addingTimeInterval(-$0) }, now: now)
  }
  #expect(RdpRecovery.driverFailure == 0x0001_0011, "FreeRDP's ERRINFO_CLOSE_STACK_ON_DRIVER_FAILURE")
  #expect(after() == .resume)
  #expect(after(resumes: [20]) == .resume)
  #expect(after(resumes: [20, 40]) == .none, "a third crash within a minute: Windows keeps failing, stop")
  #expect(after(resumes: [61, 90]) == .resume, "older ones no longer count")
  #expect(after(failure: 0x0002_0014) == .none, "a refused password is not a driver crash")
  #expect(after(shown: false) == .none)
  #expect(after(cancelled: true) == .none)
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
