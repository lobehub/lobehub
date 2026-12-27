import Foundation
import Testing
import StreamProtocol
@testable import StreamTransport

private final class Tally: @unchecked Sendable {
  private let lock = NSLock()
  private var counts: [UInt32: Int] = [:]
  private var text: String?
  func add(_ ssrc: UInt32) { lock.withLock { counts[ssrc, default: 0] += 1 } }
  func setText(_ value: String) { lock.withLock { text = value } }
  var snapshot: ([UInt32: Int], String?) { lock.withLock { (counts, text) } }
}

private func until(_ seconds: Double = 10, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(20))
  }
}

/// Two peers on this machine, one video track carrying several windows' SSRCs (one of them not in
/// the SDP) and a control DataChannel: what the phase-0 spike proved, kept as a regression test.
@Test func oneTrackCarriesEveryWindowAndControlArrives() async throws {
  let a = try Peer(bindAddress: "127.0.0.1")
  let b = try Peer(bindAddress: "127.0.0.1")
  a.onLocalDescription = { sdp, type in b.setRemoteDescription(sdp, type: type) }
  b.onLocalDescription = { sdp, type in a.setRemoteDescription(sdp, type: type) }
  a.onLocalCandidate = { candidate, mid in b.addRemoteCandidate(candidate, mid: mid) }
  b.onLocalCandidate = { candidate, mid in a.addRemoteCandidate(candidate, mid: mid) }

  let tally = Tally()
  b.onTrack = { track in
    track.chainRtcpReceivingSession()
    track.onMessage = { data in if let ssrc = Rtp.ssrc(data) { tally.add(ssrc) } }
  }
  b.onDataChannel = { channel in channel.onText = { tally.setText($0) } }

  let declared: [UInt32] = [0x4C4F_4201, 0x4C4F_4202, 0x4C4F_4203]
  let undeclared: UInt32 = 0x4C4F_4299
  let track = try a.addTrack(VideoTrack.description(mid: "video", payloadType: 98, codec: "H265", ssrcs: declared))
  let control = try a.createDataChannel("control")
  a.setLocalDescription()
  try await until { track.isOpen && control.isOpen }

  let perStream = 3000
  for i in 0..<perStream {
    for ssrc in declared + [undeclared] {
      #expect(track.send(Rtp.packet(ssrc: ssrc, sequence: UInt16(truncatingIfNeeded: i), timestamp: UInt32(i) * 1500, payloadType: 98, payload: Data(count: 900))))
    }
    if i % 10 == 0 { try await Task.sleep(for: .milliseconds(1)) }
  }
  control.send(text: #"{"t":1,"type":"ping"}"#)

  try await until {
    let (counts, text) = tally.snapshot
    return text != nil && (declared + [undeclared]).allSatisfy { counts[$0, default: 0] >= perStream }
  }
  let (counts, text) = tally.snapshot
  for ssrc in declared + [undeclared] { #expect(counts[ssrc] == perStream) }
  guard case let .ping(ping) = StreamProtocol.parseControl(Data(text!.utf8)) else {
    Issue.record("control message did not parse as ping: \(text!)")
    return
  }
  #expect(ping.t == 1)
  a.close()
  b.close()
}
