import Darwin
import Foundation
import StreamGateway
import StreamPublisher
import Testing
@testable import StreamHelper

/// A loopback UDP socket with a receive timeout.
private final class Udp {
  let fd: Int32
  let port: UInt16
  init() {
    let sock = socket(AF_INET, SOCK_DGRAM, 0)
    var a = sockaddr_in(); a.sin_family = sa_family_t(AF_INET); a.sin_addr.s_addr = inet_addr("127.0.0.1")
    var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(sock, $0, len); return getsockname(sock, $0, &len) } }
    fd = sock
    port = UInt16(bigEndian: a.sin_port)
    var timeout = timeval(tv_sec: 3, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
  }
  func send(_ data: Data, to port: UInt16) {
    var a = sockaddr_in(); a.sin_family = sa_family_t(AF_INET); a.sin_addr.s_addr = inet_addr("127.0.0.1"); a.sin_port = port.bigEndian
    data.withUnsafeBytes { raw in _ = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { sendto(fd, raw.baseAddress, raw.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } } }
  }
  func receive() -> (Data, UInt16)? {
    var buffer = [UInt8](repeating: 0, count: 65536)
    var from = sockaddr_in(); var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    let n = withUnsafeMutablePointer(to: &from) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { recvfrom(fd, &buffer, buffer.count, 0, $0, &len) } }
    return n > 0 ? (Data(buffer[0..<n]), UInt16(bigEndian: from.sin_port)) : nil
  }
  deinit { close(fd) }
}

private func hex(_ s: String) -> Data {
  var data = Data()
  var index = s.startIndex
  while index < s.endIndex {
    let next = s.index(index, offsetBy: 2)
    data.append(UInt8(s[index..<next], radix: 16)!)
    index = next
  }
  return data
}

private let allocate = hex("000300002112a442010203040506070809101112")

@Test func tellsStunHeadersFromPaddedChannelDataOnAStream() {
  #expect(TurnFrame.measure(hex("400100")) == nil)
  #expect(TurnFrame.measure(hex("40010005"))! == (9, 12))
  #expect(TurnFrame.measure(hex("01030008"))! == (28, 28))
}

@Test func keepsTheAllocationOnItsOwnSocketAndForwardsReplies() throws {
  let upstream = Udp(), peer = Udp()
  let relays = TurnRelays.prepare([IceServer(urls: ["turn:127.0.0.1:\(upstream.port)"], username: "u", credential: "c")])
  defer { relays.close() }
  let endpoint = try #require(relays.servers.first)
  #expect(endpoint.hostname == "127.0.0.1" && endpoint.username == "u" && endpoint.password == "c")
  peer.send(Data([1, 2, 3, 4]), to: endpoint.port) // not an Allocate: does not open the tunnel
  peer.send(allocate, to: endpoint.port)
  let (request, from) = try #require(upstream.receive())
  #expect(request == allocate)
  #expect(from != peer.port)
  upstream.send(Data("reply".utf8), to: from)
  let (reply, source) = try #require(peer.receive())
  #expect(String(decoding: reply, as: UTF8.self) == "reply")
  #expect(source == endpoint.port)
}

@Test func carriesDatagramsOverAStreamPaddedToFourBytesAndSplitsTheReplies() throws {
  // A TCP server stands in for the TLS one: the framing is the same.
  let listener = socket(AF_INET, SOCK_STREAM, 0)
  defer { close(listener) }
  var a = sockaddr_in(); a.sin_family = sa_family_t(AF_INET); a.sin_addr.s_addr = inet_addr("127.0.0.1")
  var len = socklen_t(MemoryLayout<sockaddr_in>.size)
  _ = withUnsafeMutablePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, len); return getsockname(listener, $0, &len) } }
  listen(listener, 1)
  let port = UInt16(bigEndian: a.sin_port)
  let relays = TurnRelays.prepare([IceServer(urls: ["turns:127.0.0.1:\(port)"], username: "u", credential: "c")], useTLS: false)
  defer { relays.close() }
  let endpoint = try #require(relays.servers.first)
  let peer = Udp()
  peer.send(allocate, to: endpoint.port)
  let channelData = hex("4001000501020304ff") // 9 bytes: padded to 12 on the stream
  peer.send(channelData, to: endpoint.port)
  let conn = accept(listener, nil, nil)
  defer { close(conn) }
  var timeout = timeval(tv_sec: 3, tv_usec: 0)
  setsockopt(conn, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
  var got = Data()
  var buffer = [UInt8](repeating: 0, count: 4096)
  while got.count < 32 {
    let n = read(conn, &buffer, buffer.count)
    if n <= 0 { break }
    got.append(contentsOf: buffer[0..<n])
  }
  #expect(got == allocate + channelData + Data([0, 0, 0]))
  // Two frames in one write come back as two datagrams, padding dropped.
  let back = hex("01010000" + "2112a442010203040506070809101112") + channelData + Data([0, 0, 0])
  _ = back.withUnsafeBytes { write(conn, $0.baseAddress, $0.count) }
  let (first, _) = try #require(peer.receive())
  let (second, _) = try #require(peer.receive())
  #expect(first.count == 20)
  #expect(second == channelData)
}

@Test func prefersTlsOn443AndFallsBackToWhatLibjuiceCanUse() {
  let servers = [IceServer(urls: ["stun:stun.example:3478", "turn:turn.example:3478?transport=udp", "turns:turn.example:5349?transport=tcp",
                                  "turns:turn.example:443?transport=tcp", "turn:turn.example:3478?transport=tcp"], username: "u", credential: "c")]
  let relays = TurnRelays.prepare(servers)
  defer { relays.close() }
  // One TLS tunnel and one UDP tunnel, then STUN.
  #expect(relays.servers.map { $0.hostname } == ["127.0.0.1", "127.0.0.1", "stun.example"])
  #expect(RtcIceServers.endpoints(servers).filter { $0.kind == .turnTls }.map { $0.port } == [5349, 443])
  #expect(TurnRelays.prepare([IceServer(urls: ["stun:stun.example"])]).servers.map { $0.kind } == [RtcIceServer.Kind.stun])
}

@Test func relayOnlyKeepsEveryDirectAddressOut() {
  #expect(RelayOnly.allows(candidate: "candidate:1 1 UDP 1 203.0.113.5 50000 typ relay raddr 0.0.0.0 rport 0"))
  #expect(!RelayOnly.allows(candidate: "candidate:2 1 UDP 2 192.168.1.4 50001 typ host"))
  #expect(!RelayOnly.allows(candidate: "a=candidate:3 1 UDP 3 198.51.100.7 50002 typ srflx raddr 192.168.1.4 rport 50001"))
  #expect(RelayOnly.allows(candidate: "")) // end of candidates
  let sdp = "v=0\r\na=candidate:2 1 UDP 2 192.168.1.4 50001 typ host\r\na=candidate:1 1 UDP 1 203.0.113.5 50000 typ relay raddr 0.0.0.0 rport 0\r\na=end-of-candidates"
  #expect(RelayOnly.strip(sdp: sdp) == "v=0\r\na=candidate:1 1 UDP 1 203.0.113.5 50000 typ relay raddr 0.0.0.0 rport 0\r\na=end-of-candidates")
}
