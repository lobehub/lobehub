import Darwin
import Foundation
import Network
import StreamGateway
import StreamPublisher

// transport/turnTunnel.ts: libjuice speaks TURN over UDP only. A TURN server reachable only over TLS
// (a network that lets nothing but 443 out) is reached through a loopback UDP port whose datagrams
// are carried over a TLS stream, and back. A UDP TURN server gets the same treatment so the
// allocation lives on its own socket (a separate UDP forwarder let allocations fail behind Surge).

/// RFC 8656 §12.4: on a stream, ChannelData is padded to four bytes. STUN lengths exclude the
/// 20-byte header and already include all attribute padding.
enum TurnFrame {
  static func measure(_ data: Data) -> (length: Int, padded: Int)? {
    guard data.count >= 4 else { return nil }
    let start = data.startIndex
    let channel = data[start] & 0xC0 == 0x40
    let length = Int(data[start + 2]) << 8 | Int(data[start + 3])
    let total = length + (channel ? 4 : 20)
    return (total, (total + 3) & ~3)
  }

  /// A STUN Allocate request: the only datagram that may open the tunnel.
  static func isAllocate(_ data: Data) -> Bool {
    guard data.count >= 20 else { return false }
    let s = data.startIndex
    let method = Int(data[s]) << 8 | Int(data[s + 1])
    let cookie = UInt32(data[s + 4]) << 24 | UInt32(data[s + 5]) << 16 | UInt32(data[s + 6]) << 8 | UInt32(data[s + 7])
    return method == 3 && cookie == 0x2112_A442
  }
}

public final class TurnTunnel: @unchecked Sendable {
  public static let maxQueuedBytes = 512 * 1024
  /// The loopback endpoint libjuice allocates on, with the real server's credentials.
  public let server: RtcIceServer
  private let endpoint: RtcIceServer
  private let useTLS: Bool
  private let queue = DispatchQueue(label: "lobehub.stream.turn-tunnel")
  private let fd: Int32
  private var source: DispatchSourceRead?
  private var client: sockaddr_in?
  private var upstream: NWConnection?
  private var streamBuffer = Data()
  private var queuedBytes = 0
  private var closed = false

  /// `useTLS` false carries the stream over plain TCP (tests).
  init?(endpoint: RtcIceServer, useTLS: Bool = true) {
    self.endpoint = endpoint
    self.useTLS = useTLS
    let sock = socket(AF_INET, SOCK_DGRAM, 0)
    guard sock >= 0 else { return nil }
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    address.sin_port = 0
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(sock, $0, length) == 0 && getsockname(sock, $0, &length) == 0 }
    }
    guard bound else { Darwin.close(sock); return nil }
    fd = sock
    server = RtcIceServer(hostname: "127.0.0.1", port: UInt16(bigEndian: address.sin_port), kind: .turnUdp,
                          username: endpoint.username, password: endpoint.password)
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    source.setEventHandler { [weak self] in self?.receiveFromClient() }
    source.setCancelHandler { [fd] in Darwin.close(fd) }
    self.source = source
    source.resume()
  }

  public func close() {
    queue.async {
      guard !self.closed else { return }
      self.closed = true
      self.upstream?.cancel()
      self.source?.cancel()
    }
  }

  private func receiveFromClient() {
    var buffer = [UInt8](repeating: 0, count: 65536)
    var from = sockaddr_in()
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let n = withUnsafeMutablePointer(to: &from) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { recvfrom(fd, &buffer, buffer.count, 0, $0, &length) }
    }
    guard n > 0, !closed, from.sin_addr.s_addr == inet_addr("127.0.0.1") else { return }
    let packet = Data(buffer[0..<n])
    guard let frame = TurnFrame.measure(packet), packet.count >= frame.length, packet.count <= frame.padded else { return }
    if client == nil {
      guard TurnFrame.isAllocate(packet) else { return }
      client = from
      openUpstream()
    }
    guard from.sin_port == client?.sin_port, let upstream else { return }
    if endpoint.kind == .turnUdp {
      upstream.send(content: packet, completion: .idempotent)
      return
    }
    // Bound latency and memory when the server stops reading.
    guard queuedBytes <= Self.maxQueuedBytes else { return }
    var padded = packet
    if packet.count < frame.padded { padded.append(Data(count: frame.padded - packet.count)) }
    queuedBytes += padded.count
    upstream.send(content: padded, completion: .contentProcessed { [weak self] _ in
      self?.queue.async { self?.queuedBytes -= padded.count }
    })
  }

  private func openUpstream() {
    let host = NWEndpoint.Host(endpoint.hostname)
    let port = NWEndpoint.Port(rawValue: endpoint.port) ?? 3478
    let parameters: NWParameters
    switch endpoint.kind {
    case .turnUdp: parameters = .udp
    default:
      let tls = NWProtocolTLS.Options()
      if IPv4Address(endpoint.hostname) == nil, IPv6Address(endpoint.hostname) == nil {
        sec_protocol_options_set_tls_server_name(tls.securityProtocolOptions, endpoint.hostname)
      }
      parameters = useTLS ? NWParameters(tls: tls) : .tcp
    }
    let connection = NWConnection(host: host, port: port, using: parameters)
    upstream = connection
    connection.stateUpdateHandler = { [weak self] state in
      switch state {
      case .failed, .cancelled: self?.close()
      default: break
      }
    }
    connection.start(queue: queue)
    if endpoint.kind == .turnUdp { receiveDatagrams(connection) } else { receiveStream(connection) }
  }

  private func receiveDatagrams(_ connection: NWConnection) {
    connection.receiveMessage { [weak self] data, _, _, error in
      guard let self, !closed else { return }
      if let data { toClient(data) }
      if error == nil { receiveDatagrams(connection) }
    }
  }

  private func receiveStream(_ connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, complete, error in
      guard let self, !closed else { return }
      if let data { streamBuffer.append(data) }
      while let frame = TurnFrame.measure(streamBuffer), streamBuffer.count >= frame.padded {
        toClient(streamBuffer.prefix(frame.length))
        streamBuffer.removeFirst(frame.padded)
      }
      if complete || error != nil { close(); return }
      receiveStream(connection)
    }
  }

  private func toClient(_ data: Data) {
    guard var client else { return }
    data.withUnsafeBytes { raw in
      _ = withUnsafePointer(to: &client) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
          sendto(fd, raw.baseAddress, raw.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }
      }
    }
  }
}

/// The ICE servers a session uses: TURN behind loopback tunnels, TLS on 443 preferred, then UDP
/// (libdatachannel shuffles the list and uses only two TURN endpoints; duplicate UDP URLs could crowd
/// out the TLS tunnel). Without any tunnel it falls back to the servers libjuice can use directly.
public struct TurnRelays: Sendable {
  public let servers: [RtcIceServer]
  private let tunnels: [TurnTunnel]

  public static func prepare(_ input: [IceServer], useTLS: Bool = true) -> TurnRelays {
    let endpoints = RtcIceServers.endpoints(input)
    let tls = endpoints.filter { $0.kind == .turnTls }
    let selected = [tls.first { $0.port == 443 } ?? tls.first, endpoints.first { $0.kind == .turnUdp }].compactMap { $0 }
    let tunnels = selected.compactMap { TurnTunnel(endpoint: $0, useTLS: useTLS) }
    guard !tunnels.isEmpty else { return TurnRelays(servers: endpoints.filter { $0.kind != .turnTls }, tunnels: []) }
    return TurnRelays(servers: tunnels.map(\.server) + endpoints.filter { $0.kind == .stun }, tunnels: tunnels)
  }

  public func close() { tunnels.forEach { $0.close() } }
}

/// transport/relayOnly.ts: signaling through which two peers meet only via TURN, neither learning a
/// direct address of the other. Hiding our own candidates is not enough: libjuice still probes every
/// remote one from its host sockets and connects directly.
public enum RelayOnly {
  static func isCandidate(_ line: String) -> Bool { line.contains("candidate:") }
  static func isRelay(_ line: String) -> Bool { line.contains(" typ relay") }

  /// Whether a trickled candidate may pass.
  public static func allows(candidate: String) -> Bool { !isCandidate(candidate) || isRelay(candidate) }

  /// The description without direct candidates.
  public static func strip(sdp: String) -> String {
    sdp.components(separatedBy: "\n").map { $0.hasSuffix("\r") ? String($0.dropLast()) : $0 }
      .filter { !isCandidate($0) || isRelay($0) }.joined(separator: "\r\n")
  }
}
