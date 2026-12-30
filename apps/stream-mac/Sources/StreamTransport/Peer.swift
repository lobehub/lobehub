import CDataChannel
import Foundation

public enum TransportError: Error, Equatable {
  case failed(String, Int32)
}

/// One libdatachannel object (PeerConnection, Track or DataChannel) and the callbacks it reaches us
/// through. libdatachannel calls back on its own threads; handlers must be set before the object can
/// fire (before negotiation starts) and must not block.
public class Channel: @unchecked Sendable {
  public let id: Int32
  public var onOpen: (@Sendable () -> Void)?
  public var onClosed: (@Sendable () -> Void)?
  public var onMessage: (@Sendable (Data) -> Void)?
  public var onText: (@Sendable (String) -> Void)?
  private let openFlag = NSLock()
  private var opened = false

  init(id: Int32) {
    self.id = id
    rtcSetUserPointer(id, Unmanaged.passUnretained(self).toOpaque())
    rtcSetOpenCallback(id) { _, ptr in
      let channel = Unmanaged<Channel>.fromOpaque(ptr!).takeUnretainedValue()
      channel.openFlag.withLock { channel.opened = true }
      channel.onOpen?()
    }
    rtcSetClosedCallback(id) { _, ptr in
      let channel = Unmanaged<Channel>.fromOpaque(ptr!).takeUnretainedValue()
      channel.openFlag.withLock { channel.opened = false }
      channel.onClosed?()
    }
    rtcSetMessageCallback(id) { _, message, size, ptr in
      guard let message, let ptr else { return }
      let channel = Unmanaged<Channel>.fromOpaque(ptr).takeUnretainedValue()
      if size >= 0 {
        channel.onMessage?(Data(bytes: message, count: Int(size)))
      } else {
        channel.onText?(String(cString: message))
      }
    }
  }

  public var isOpen: Bool { openFlag.withLock { opened } }

  /// False when the object is closed or its send buffer refused the message.
  @discardableResult
  public func send(_ data: Data) -> Bool {
    data.withUnsafeBytes { raw in
      rtcSendMessage(id, raw.baseAddress?.assumingMemoryBound(to: CChar.self), Int32(data.count)) >= 0
    }
  }

  @discardableResult
  public func send(text: String) -> Bool {
    text.withCString { rtcSendMessage(id, $0, -1) >= 0 }
  }
}

public final class DataChannel: Channel, @unchecked Sendable {}

public final class Track: Channel, @unchecked Sendable {
  /// Lets the receiving end send receiver reports, NACKs and PLIs for what arrives on this track.
  public func chainRtcpReceivingSession() { rtcChainRtcpReceivingSession(id) }
}

/// A WebRTC peer connection: signaling goes out through the callbacks and comes back through
/// setRemoteDescription / addRemoteCandidate.
public final class Peer: @unchecked Sendable {
  public let id: Int32
  public var onLocalDescription: (@Sendable (_ sdp: String, _ type: String) -> Void)?
  public var onLocalCandidate: (@Sendable (_ candidate: String, _ mid: String) -> Void)?
  public var onStateChange: (@Sendable (Int32) -> Void)?
  public var onTrack: (@Sendable (Track) -> Void)?
  public var onDataChannel: (@Sendable (DataChannel) -> Void)?
  /// Tracks and channels stay alive as long as the peer: libdatachannel holds a raw pointer to each.
  private let lock = NSLock()
  private var children: [Channel] = []

  public init(iceServers: [String] = [], bindAddress: String? = nil) throws {
    let servers = iceServers.map { strdup($0) }
    defer { servers.forEach { free($0) } }
    var pointers = servers.map { UnsafePointer($0) }
    var config = rtcConfiguration()
    let pc: Int32 = pointers.withUnsafeMutableBufferPointer { buffer in
      config.iceServers = buffer.count > 0 ? buffer.baseAddress : nil
      config.iceServersCount = Int32(buffer.count)
      if let bindAddress {
        return bindAddress.withCString { bind in
          config.bindAddress = bind
          return rtcCreatePeerConnection(&config)
        }
      }
      return rtcCreatePeerConnection(&config)
    }
    guard pc >= 0 else { throw TransportError.failed("rtcCreatePeerConnection", pc) }
    id = pc
    rtcSetUserPointer(pc, Unmanaged.passUnretained(self).toOpaque())
    rtcSetLocalDescriptionCallback(pc) { _, sdp, type, ptr in
      let peer = Unmanaged<Peer>.fromOpaque(ptr!).takeUnretainedValue()
      peer.onLocalDescription?(String(cString: sdp!), String(cString: type!))
    }
    rtcSetLocalCandidateCallback(pc) { _, candidate, mid, ptr in
      let peer = Unmanaged<Peer>.fromOpaque(ptr!).takeUnretainedValue()
      peer.onLocalCandidate?(String(cString: candidate!), mid.map { String(cString: $0) } ?? "")
    }
    rtcSetStateChangeCallback(pc) { _, state, ptr in
      let peer = Unmanaged<Peer>.fromOpaque(ptr!).takeUnretainedValue()
      peer.onStateChange?(Int32(state.rawValue))
    }
    rtcSetTrackCallback(pc) { _, tr, ptr in
      let peer = Unmanaged<Peer>.fromOpaque(ptr!).takeUnretainedValue()
      peer.onTrack?(peer.keep(Track(id: tr)))
    }
    rtcSetDataChannelCallback(pc) { _, dc, ptr in
      let peer = Unmanaged<Peer>.fromOpaque(ptr!).takeUnretainedValue()
      peer.onDataChannel?(peer.keep(DataChannel(id: dc)))
    }
  }

  private func keep<T: Channel>(_ child: T) -> T {
    lock.withLock { children.append(child) }
    return child
  }

  /// Adds a track from an SDP media description (see VideoTrack.description).
  public func addTrack(_ mediaDescription: String) throws -> Track {
    let tr = rtcAddTrack(id, mediaDescription)
    guard tr >= 0 else { throw TransportError.failed("rtcAddTrack", tr) }
    return keep(Track(id: tr))
  }

  public func createDataChannel(_ label: String) throws -> DataChannel {
    let dc = rtcCreateDataChannel(id, label)
    guard dc >= 0 else { throw TransportError.failed("rtcCreateDataChannel", dc) }
    return keep(DataChannel(id: dc))
  }

  public func setLocalDescription() { rtcSetLocalDescription(id, nil) }

  public func setRemoteDescription(_ sdp: String, type: String) { rtcSetRemoteDescription(id, sdp, type) }

  public func addRemoteCandidate(_ candidate: String, mid: String) { rtcAddRemoteCandidate(id, candidate, mid) }

  public func close() {
    rtcClosePeerConnection(id)
    rtcDeletePeerConnection(id)
  }
}

public enum VideoTrack {
  /// The SDP media section for one video track carrying every listed SSRC. More SSRCs can arrive on
  /// it later without renegotiation; the control channel says which window each one is.
  public static func description(mid: String, payloadType: Int, codec: String, ssrcs: [UInt32], cname: String = "lobe") -> String {
    var lines = [
      "m=video 9 UDP/TLS/RTP/SAVPF \(payloadType)",
      "a=mid:\(mid)",
      "a=sendrecv",
      "a=rtpmap:\(payloadType) \(codec)/90000",
      "a=rtcp-fb:\(payloadType) nack",
      "a=rtcp-fb:\(payloadType) nack pli",
    ]
    lines += ssrcs.map { "a=ssrc:\($0) cname:\(cname)" }
    return lines.joined(separator: "\r\n") + "\r\n"
  }
}

public enum Rtp {
  /// The SSRC of an RTP packet; nil for RTCP or anything too short.
  public static func ssrc(_ packet: Data) -> UInt32? {
    guard packet.count >= 12 else { return nil }
    let payloadType = packet[packet.startIndex + 1] & 0x7F
    if (72...76).contains(payloadType) { return nil }
    return packet[(packet.startIndex + 8)..<(packet.startIndex + 12)].reduce(0) { $0 << 8 | UInt32($1) }
  }

  public static func packet(ssrc: UInt32, sequence: UInt16, timestamp: UInt32, payloadType: UInt8, payload: Data) -> Data {
    var header = Data([0x80, payloadType & 0x7F, UInt8(sequence >> 8), UInt8(sequence & 0xFF)])
    for shift in stride(from: 24, through: 0, by: -8) { header.append(UInt8((timestamp >> UInt32(shift)) & 0xFF)) }
    for shift in stride(from: 24, through: 0, by: -8) { header.append(UInt8((ssrc >> UInt32(shift)) & 0xFF)) }
    return header + payload
  }
}
