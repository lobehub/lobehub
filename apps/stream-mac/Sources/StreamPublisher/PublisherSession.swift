import CPublisherPeer
import Foundation
import StreamProtocol

/// One ICE server in libdatachannel's structured form (transport/iceServers.ts toRtcIceServers).
public struct RtcIceServer: Equatable, Sendable {
  public enum Kind: Sendable { case stun, turnUdp, turnTcp, turnTls }
  public var hostname: String
  public var port: UInt16
  public var kind: Kind
  public var username: String?
  public var password: String?
  public init(hostname: String, port: UInt16, kind: Kind, username: String? = nil, password: String? = nil) {
    self.hostname = hostname; self.port = port; self.kind = kind; self.username = username; self.password = password
  }
}

public enum VideoCodec: Sendable { case h264, h265 }

/// The sending end of a stream, wire-compatible with transport/publisherSession.ts: one video m-line
/// carrying H.264 and H.265 (switched without renegotiation), Opus audio and the six DataChannels.
/// It answers pings, orders input across the reliable and lossy channels, and surfaces keyframe
/// requests, receiver reports and control messages. Callbacks run on libdatachannel's threads.
public final class PublisherSession: @unchecked Sendable {
  public var onLocalDescription: (@Sendable (_ sdp: String, _ type: String) -> Void)?
  public var onLocalCandidate: (@Sendable (_ candidate: String, _ mid: String) -> Void)?
  public var onState: (@Sendable (String) -> Void)?
  public var onControl: (@Sendable (ControlMessage) -> Void)?
  public var onInput: (@Sendable (InputMessage) -> Void)?
  public var onStats: (@Sendable (StatsReport) -> Void)?
  public var onKeyframeRequest: (@Sendable () -> Void)?
  /// The viewer asked a keyframe of a window stream (addStream).
  public var onStreamKeyframeRequest: (@Sendable (UInt32) -> Void)?
  public var onClipboard: (@Sendable (Data, _ binary: Bool) -> Void)?
  public var onFiles: (@Sendable (Data, _ binary: Bool) -> Void)?

  public let interfaces = StreamInterfaces()
  private let lock = NSLock()
  private var peer: OpaquePointer?
  private var order = PointerOrder()
  private let box: Unmanaged<Box>

  /// Carries the session to the C callbacks; it exists before the session finishes initializing.
  private final class Box { weak var session: PublisherSession? }

  /// `bindAddress` keeps ICE on one local address (tests use 127.0.0.1); nil uses every interface.
  public init?(iceServers: [RtcIceServer], bindAddress: String? = nil) {
    let box = Box()
    self.box = Unmanaged.passRetained(box)
    var strings: [UnsafeMutablePointer<CChar>] = []
    defer { strings.forEach { free($0) } }
    func c(_ value: String?) -> UnsafePointer<CChar>? {
      guard let value, let copy = strdup(value) else { return nil }
      strings.append(copy)
      return UnsafePointer(copy)
    }
    let servers = iceServers.map { server -> lsp_ice_server in
      let kind: lsp_ice_kind = switch server.kind {
      case .stun: LSP_ICE_STUN
      case .turnUdp: LSP_ICE_TURN_UDP
      case .turnTcp: LSP_ICE_TURN_TCP
      case .turnTls: LSP_ICE_TURN_TLS
      }
      return lsp_ice_server(hostname: c(server.hostname), port: server.port, kind: kind,
                            username: c(server.username), password: c(server.password))
    }
    var callbacks = lsp_callbacks()
    callbacks.user = self.box.toOpaque()
    callbacks.on_local_description = { user, sdp, type in
      PublisherSession.session(user)?.onLocalDescription?(String(cString: sdp!), String(cString: type!))
    }
    callbacks.on_local_candidate = { user, candidate, mid in
      PublisherSession.session(user)?.onLocalCandidate?(String(cString: candidate!), String(cString: mid!))
    }
    callbacks.on_state = { user, state in PublisherSession.session(user)?.onState?(String(cString: state!)) }
    callbacks.on_channel_message = { user, channel, data, size, binary in
      let bytes = data.map { Data(bytes: $0, count: size) } ?? Data()
      PublisherSession.session(user)?.received(channel, bytes, binary: binary)
    }
    callbacks.on_keyframe_request = { user in PublisherSession.session(user)?.onKeyframeRequest?() }
    callbacks.on_stream_keyframe_request = { user, ssrc in PublisherSession.session(user)?.onStreamKeyframeRequest?(ssrc) }
    // Every stored property is set, so deinit runs on this failure too and releases the box.
    guard let created = servers.withUnsafeBufferPointer({ lsp_create($0.baseAddress, Int32($0.count), bindAddress, callbacks) }) else {
      return nil
    }
    peer = created
    box.session = self
  }

  deinit {
    if let peer { lsp_destroy(peer) }
    box.release()
  }

  /// Sends libdatachannel's log to stderr: 0 none … 6 verbose; `onLine` also gets each line (once
  /// per process: libdatachannel has one logger).
  public static func log(level: Int32, onLine: (@Sendable (String) -> Void)? = nil) {
    logListener.withLock { $0 = onLine }
    lsp_init_logger(level, onLine == nil ? nil : { line in
      guard let line else { return }
      let text = String(cString: line)
      PublisherSession.logListener.withLock { $0 }?(text)
    })
  }

  private static let logListener = Locked<(@Sendable (String) -> Void)?>(nil)

  /// What the last failed call on this thread reported.
  public static var lastError: String { String(cString: lsp_last_error()) }

  private static func session(_ user: UnsafeMutableRawPointer?) -> PublisherSession? {
    guard let user else { return nil }
    return Unmanaged<Box>.fromOpaque(user).takeUnretainedValue().session
  }

  /// Creates the offer, which arrives through `onLocalDescription`.
  public func start() { withPeer { _ = lsp_start($0) } }

  public func setRemoteDescription(sdp: String, type: String) { withPeer { _ = lsp_set_remote_description($0, sdp, type) } }

  public func addRemoteCandidate(_ candidate: String, mid: String) { withPeer { _ = lsp_add_remote_candidate($0, candidate, mid) } }

  /// Switches the packetizer; the caller follows with a keyframe in the new codec.
  public func useCodec(_ codec: VideoCodec) { withPeer { lsp_use_codec($0, codec == .h264 ? LSP_CODEC_H264 : LSP_CODEC_H265) } }

  public func setPacing(bitsPerSecond: Double) { withPeer { lsp_set_pacing($0, bitsPerSecond) } }

  /// The kind of path ICE settled on, once it has.
  public var link: StreamLink? { selectedPair?.link }

  var selectedPair: (link: StreamLink, local: String, remote: String)? {
    var local = [CChar](repeating: 0, count: 256)
    var remote = [CChar](repeating: 0, count: 256)
    let known = withPeer { lsp_selected_pair($0, &local, local.count, &remote, remote.count) == 0 } ?? false
    return known ? LinkClass.selectedPair(local: String(cString: local), remote: String(cString: remote)) : nil
  }

  public var videoOpen: Bool { withPeer { lsp_video_open($0) } ?? false }

  public var controlOpen: Bool { withPeer { lsp_channel_open($0, LSP_CHANNEL_CONTROL) } ?? false }

  /// Sends one AVCC access unit, with the raw parameter sets put in front of a keyframe. False when
  /// it was not handed over: the track is not open yet, the session closed, or `codec` is not the
  /// one in use (frames an encoder still drains after a switch).
  @discardableResult
  public func sendVideo(_ accessUnit: Data, codec: VideoCodec, paramSets: [Data] = [], captureUs: Int64) -> Bool {
    var payload = Data(capacity: accessUnit.count + paramSets.reduce(0) { $0 + $1.count + 4 })
    for set in paramSets {
      withUnsafeBytes(of: UInt32(set.count).bigEndian) { payload.append(contentsOf: $0) }
      payload.append(set)
    }
    payload.append(accessUnit)
    return withPeer { peer in payload.withUnsafeBytes { lsp_send_video(peer, codec == .h264 ? LSP_CODEC_H264 : LSP_CODEC_H265, $0.bindMemory(to: UInt8.self).baseAddress, $0.count, captureUs) } } ?? false
  }

  /// A window stream on the video track: its own SSRC, codec, packetizer and NACK history. False when
  /// the SSRC is taken.
  @discardableResult
  public func addStream(ssrc: UInt32, codec: VideoCodec) -> Bool {
    withPeer { lsp_add_stream($0, ssrc, codec == .h264 ? LSP_CODEC_H264 : LSP_CODEC_H265) } ?? false
  }

  public func removeStream(ssrc: UInt32) { withPeer { lsp_remove_stream($0, ssrc) } }

  /// One app's sound on the audio track, under its own SSRC (0x4c4f4400…, 16 of them).
  @discardableResult
  public func addAudioStream(ssrc: UInt32) -> Bool { withPeer { lsp_add_audio_stream($0, ssrc) } ?? false }

  public func removeAudioStream(ssrc: UInt32) { withPeer { lsp_remove_audio_stream($0, ssrc) } }

  @discardableResult
  public func sendAudioStream(ssrc: UInt32, _ packet: Data, captureUs: Int64) -> Bool {
    withPeer { peer in packet.withUnsafeBytes { lsp_send_audio_stream(peer, ssrc, $0.bindMemory(to: UInt8.self).baseAddress, $0.count, captureUs) } } ?? false
  }

  /// Packets of `ssrc` sent again for a NACK.
  public func resentPackets(ssrc: UInt32) -> UInt64 { withPeer { lsp_resent_packets($0, ssrc) } ?? 0 }

  /// One AVCC access unit on a window stream, as sendVideo.
  @discardableResult
  public func sendStream(ssrc: UInt32, _ accessUnit: Data, paramSets: [Data] = [], captureUs: Int64) -> Bool {
    let payload = Self.avcc(accessUnit, paramSets: paramSets)
    return withPeer { peer in payload.withUnsafeBytes { lsp_send_stream(peer, ssrc, $0.bindMemory(to: UInt8.self).baseAddress, $0.count, captureUs) } } ?? false
  }

  static func avcc(_ accessUnit: Data, paramSets: [Data]) -> Data {
    var payload = Data(capacity: accessUnit.count + paramSets.reduce(0) { $0 + $1.count + 4 })
    for set in paramSets {
      withUnsafeBytes(of: UInt32(set.count).bigEndian) { payload.append(contentsOf: $0) }
      payload.append(set)
    }
    payload.append(accessUnit)
    return payload
  }

  @discardableResult
  public func sendAudio(_ packet: Data, captureUs: Int64) -> Bool {
    withPeer { peer in packet.withUnsafeBytes { lsp_send_audio(peer, $0.bindMemory(to: UInt8.self).baseAddress, $0.count, captureUs) } } ?? false
  }

  public func sendControl(_ message: ControlMessage) { send(LSP_CHANNEL_CONTROL, StreamProtocol.encode(message), binary: false) }

  public func sendClipboard(_ wire: Data, binary: Bool) { send(LSP_CHANNEL_CLIPBOARD, wire, binary: binary) }

  public func sendFiles(_ wire: Data) { send(LSP_CHANNEL_FILES, wire, binary: false) }

  /// Files dragged out of the picture: their bytes are binary frames (DragOut.swift).
  public func sendFiles(_ wire: Data, binary: Bool) { send(LSP_CHANNEL_FILES, wire, binary: binary) }

  public func close() {
    lock.withLock {
      guard let peer else { return }
      lsp_close(peer)
    }
  }

  // MARK: -

  private func send(_ channel: lsp_channel, _ data: Data, binary: Bool) {
    withPeer { peer in _ = data.withUnsafeBytes { lsp_send(peer, channel, $0.bindMemory(to: UInt8.self).baseAddress, $0.count, binary) } }
  }

  @discardableResult
  private func withPeer<T>(_ body: (OpaquePointer) -> T) -> T? {
    lock.withLock { peer.map(body) }
  }

  private func received(_ channel: lsp_channel, _ data: Data, binary: Bool) {
    switch channel {
    case LSP_CHANNEL_CONTROL:
      guard !binary, let message = StreamProtocol.parseControl(data) else { return }
      if case let .ping(ping) = message {
        sendControl(.pong(ping))
      } else {
        onControl?(message)
      }
    case LSP_CHANNEL_INPUT:
      guard !binary, let message = StreamProtocol.parseInput(data) else { return }
      lock.withLock { order.applied(message.sequence) }
      onInput?(message)
    case LSP_CHANNEL_POINTER:
      guard !binary, let message = StreamProtocol.parseInput(data), message.isMove else { return }
      if lock.withLock({ order.acceptMove(message.sequence) }) { onInput?(message) }
    case LSP_CHANNEL_STATS:
      guard !binary, let report = StreamProtocol.parseStats(data) else { return }
      onStats?(report)
    case LSP_CHANNEL_CLIPBOARD: onClipboard?(data, binary)
    case LSP_CHANNEL_FILES: onFiles?(data, binary)
    default: break
    }
  }
}
