import CPublisherPeer
import Foundation
import StreamProtocol
import StreamPublisher

/// The receiving end of a stream, wire-compatible with transport/viewerSession.ts: answers the
/// publisher's offer, reassembles RTP into access units with no jitter buffer, asks for lost packets
/// with NACKs and gives a gap about one RTT before dropping the frame and asking for a keyframe, and
/// reports what it receives so the publisher can adapt its bitrate. Callbacks run on `queue`.
public final class ViewerSession: @unchecked Sendable {
  public static let viewerSsrc: UInt32 = 0x4c4f_4210
  static let videoSsrcs: (h264: UInt32, h265: UInt32) = (0x4c4f_4201, 0x4c4f_4202)
  static let payloadTypes: [UInt8: RtpVideoCodec] = [96: .h264, 98: .h265]
  static let opusPayloadType: UInt8 = 111

  public struct ReceivedUnit: Sendable {
    public var unit: AccessUnit
    public var codec: RtpVideoCodec
    public var receivedMs: Double
  }

  public var onLocalDescription: (@Sendable (_ sdp: String, _ type: String) -> Void)?
  public var onLocalCandidate: (@Sendable (_ candidate: String, _ mid: String) -> Void)?
  public var onState: (@Sendable (String) -> Void)?
  public var onAccessUnit: (@Sendable (ReceivedUnit) -> Void)?
  /// An access unit of a window stream (an SSRC other than the main ones), by SSRC.
  public var onStreamUnit: (@Sendable (UInt32, ReceivedUnit) -> Void)?
  /// Opus packets in sending order; late and duplicate ones already dropped.
  public var onAudio: (@Sendable (_ data: Data, _ timestamp: UInt32) -> Void)?
  /// One app's sound (an SSRC from the app pool, named by app-audio).
  public var onAppAudio: (@Sendable (_ ssrc: UInt32, _ data: Data, _ timestamp: UInt32) -> Void)?
  static let mainAudioSsrc: UInt32 = 0x4c4f_4203
  public var onControl: (@Sendable (ControlMessage) -> Void)?
  /// The control channel opened: the first moment a hello can reach the publisher.
  public var onControlOpen: (@Sendable () -> Void)?
  /// The round trip measured by the last pong, about once a second.
  public var onRtt: (@Sendable (Double) -> Void)?
  public var onClipboard: (@Sendable (Data, _ binary: Bool) -> Void)?
  public var onRdpAvailable: (@Sendable (Bool) -> Void)?
  public var onRdp: (@Sendable (Data) -> Void)?
  /// The publisher's rdp-udp track opened: RDP-UDP datagrams can go both ways from now on.
  public var onRdpUdpOpen: (@Sendable () -> Void)?
  /// One RDP-UDP datagram from the publisher.
  public var onRdpUdp: (@Sendable (Data) -> Void)?
  public var onFiles: (@Sendable (Data, _ binary: Bool) -> Void)?

  /// Latest control-channel round trip.
  public private(set) var rttMs: Double = 50

  public let queue = DispatchQueue(label: "lobehub.stream.viewer")
  private var viewer: OpaquePointer?
  private let box: Unmanaged<Box>
  private final class Box { weak var session: ViewerSession? }

  private struct VideoStream { var assembler: FrameAssembler; var codec: RtpVideoCodec; var nack: NackTracker; var ssrc: UInt32 }
  /// The main stream by payload type (its codec switches keep their SSRC), window streams by SSRC.
  private var streams: [UInt64: VideoStream] = [:]
  private var keyframeRequestMs: [UInt32: Double] = [:]
  private let stats = ReceiveStats()

  /// All video SSRCs share congestion control. Sample its inputs without draining the NACK
  /// tracker a second time. Sequence gaps include packets recovered later.
  public struct Reception: Sendable {
    public fileprivate(set) var packets = 0, gaps = 0, nacks = 0, dropped = 0
    public fileprivate(set) var peakRiseMs = 0.0
  }
  private var reception = Reception()

  /// Called on the viewer queue at each pong.
  public func takeReception() -> Reception {
    defer { reception = Reception() }
    return reception
  }
  private var lastVideoSsrc: UInt32?
  /// Per audio SSRC: the main sound and each app's keep their own order.
  private var audioOrder: [UInt32: (Unwrapper, Int64)] = [:]
  private var lastKeyframeRequestMs = -Double.infinity
  private var inputSequence = 0
  private var closed = false
  private var timers: [DispatchSourceTimer] = []
  private let lock = NSLock()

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
      return lsp_ice_server(hostname: c(server.hostname), port: server.port, kind: kind, username: c(server.username), password: c(server.password))
    }
    var callbacks = lsv_callbacks()
    callbacks.user = self.box.toOpaque()
    callbacks.on_local_description = { user, sdp, type in ViewerSession.session(user)?.onLocalDescription?(String(cString: sdp!), String(cString: type!)) }
    callbacks.on_local_candidate = { user, candidate, mid in ViewerSession.session(user)?.onLocalCandidate?(String(cString: candidate!), String(cString: mid!)) }
    callbacks.on_state = { user, state in
      guard let session = ViewerSession.session(user) else { return }
      let text = String(cString: state!)
      session.queue.async { session.onState?(text) }
    }
    callbacks.on_channel_open = { user, channel in
      guard let session = ViewerSession.session(user) else { return }
      if channel == LSP_CHANNEL_CONTROL { session.queue.async { session.onControlOpen?() } }
      if channel == LSP_CHANNEL_RDP { session.queue.async { session.onRdpAvailable?(true) } }
    }
    callbacks.on_channel_close = { user, channel in
      guard channel == LSP_CHANNEL_RDP, let session = ViewerSession.session(user) else { return }
      session.queue.async { session.onRdpAvailable?(false) }
    }
    callbacks.on_channel_message = { user, channel, data, size, binary in
      guard let session = ViewerSession.session(user) else { return }
      let bytes = data.map { Data(bytes: $0, count: size) } ?? Data()
      session.queue.async { session.received(channel, bytes, binary: binary) }
    }
    callbacks.on_media_open = { user, media in
      guard let session = ViewerSession.session(user), media == LSV_MEDIA_VIDEO else { return }
      // A still screen produces no frames, so nothing would ever reveal that a keyframe is missing.
      session.queue.async { session.requestKeyframe() }
    }
    callbacks.on_rdp_udp_open = { user in
      guard let session = ViewerSession.session(user) else { return }
      session.queue.async { session.onRdpUdpOpen?() }
    }
    callbacks.on_rdp_udp = { user, data, size in
      guard let session = ViewerSession.session(user), let data else { return }
      let bytes = Data(bytes: data, count: size)
      session.queue.async { session.onRdpUdp?(bytes) }
    }
    callbacks.on_rtp = { user, media, data, size in
      guard let session = ViewerSession.session(user), let data else { return }
      let bytes = Data(bytes: data, count: size)
      session.queue.async { media == LSV_MEDIA_AUDIO ? session.onAudioRtp(bytes) : session.onVideoRtp(bytes) }
    }
    guard let created = servers.withUnsafeBufferPointer({ lsv_create($0.baseAddress, Int32($0.count), bindAddress, callbacks) }) else {
      return nil // deinit releases the box
    }
    viewer = created
    box.session = self
    startTimers()
  }

  deinit {
    timers.forEach { $0.cancel() }
    if let viewer { lsv_destroy(viewer) }
    box.release()
  }

  private static func session(_ user: UnsafeMutableRawPointer?) -> ViewerSession? {
    guard let user else { return nil }
    return Unmanaged<Box>.fromOpaque(user).takeUnretainedValue().session
  }

  public func setRemoteDescription(sdp: String, type: String) { withViewer { _ = lsv_set_remote_description($0, sdp, type) } }
  public func addRemoteCandidate(_ candidate: String, mid: String) { withViewer { _ = lsv_add_remote_candidate($0, candidate, mid) } }

  public var controlOpen: Bool { withViewer { lsv_channel_open($0, LSP_CHANNEL_CONTROL) } ?? false }
  public var rdpOpen: Bool { withViewer { lsv_channel_open($0, LSP_CHANNEL_RDP) } ?? false }
  public func sendRdp(_ data: Data) { _ = send(LSP_CHANNEL_RDP, data, binary: true) }
  public var rdpUdpOpen: Bool { withViewer { lsv_rdp_udp_open($0) } ?? false }
  public func sendRdpUdp(_ data: Data) {
    _ = withViewer { viewer in data.withUnsafeBytes { lsv_send_rdp_udp(viewer, $0.bindMemory(to: UInt8.self).baseAddress, data.count) } }
  }
  public var filesOpen: Bool { withViewer { lsv_channel_open($0, LSP_CHANNEL_FILES) } ?? false }

  /// The kind of path ICE settled on, once it has.
  public var link: StreamLink? { selectedPair?.link }

  public var selectedPair: (link: StreamLink, local: String, remote: String)? {
    withViewer { viewer -> (link: StreamLink, local: String, remote: String)? in
      var local = [CChar](repeating: 0, count: 512), remote = [CChar](repeating: 0, count: 512)
      guard lsv_selected_pair(viewer, &local, local.count, &remote, remote.count) == 0 else { return nil }
      return LinkClass.selectedPair(local: String(cString: local), remote: String(cString: remote))
    } ?? nil
  }

  @discardableResult
  public func sendControl(_ message: ControlMessage) -> Bool {
    guard let data = try? JSONEncoder().encode(message) else { return false }
    return send(LSP_CHANNEL_CONTROL, data, binary: false)
  }

  @discardableResult
  public func sendClipboard(_ data: Data, binary: Bool) -> Bool { send(LSP_CHANNEL_CLIPBOARD, data, binary: binary) }
  @discardableResult
  public func sendFiles(_ data: Data, binary: Bool) -> Bool { send(LSP_CHANNEL_FILES, data, binary: binary) }

  /// Stamps the next sequence number and routes moves to the lossy pointer channel.
  @discardableResult
  public func sendInput(_ message: InputMessage) -> Bool {
    let s = lock.withLock { inputSequence += 1; return inputSequence }
    guard let data = try? JSONEncoder().encode(message.sequenced(s)) else { return false }
    return send(message.isMove ? LSP_CHANNEL_POINTER : LSP_CHANNEL_INPUT, data, binary: false)
  }

  /// Asks for a keyframe, at most every 250 ms.
  public func requestKeyframe() {
    queue.async { self.requestKeyframe(nowMs: Self.nowMs()) }
  }

  /// Asks for a keyframe of one window stream, at most every 250 ms.
  public func requestKeyframe(ssrc: UInt32) {
    queue.async { self.requestStreamKeyframe(ssrc, nowMs: Self.nowMs()) }
  }

  static func isMain(_ ssrc: UInt32) -> Bool { ssrc == videoSsrcs.h264 || ssrc == videoSsrcs.h265 }

  public func close() {
    let viewer = lock.withLock { () -> OpaquePointer? in
      guard !closed else { return nil }
      closed = true
      return self.viewer
    }
    timers.forEach { $0.cancel() }
    if let viewer { lsv_close(viewer) }
  }

  // MARK: - On `queue`

  private func received(_ channel: lsp_channel, _ data: Data, binary: Bool) {
    switch channel {
    case LSP_CHANNEL_CONTROL:
      guard !binary, let message = StreamProtocol.parseControl(data) else { return }
      switch message {
      case let .pong(ping):
        rttMs = Self.nowMs() - ping.t
        onRtt?(rttMs)
      case let .ping(ping): sendControl(.pong(ping))
      default: onControl?(message)
      }
    case LSP_CHANNEL_CLIPBOARD: onClipboard?(data, binary)
    case LSP_CHANNEL_RDP: if binary && (5...16389).contains(data.count) { onRdp?(data) }
    case LSP_CHANNEL_FILES: onFiles?(data, binary)
    default: break
    }
  }

  /// Every video RTP packet as it arrives (tests).
  var onVideoPacket: ((RtpPacket) -> Void)?

  /// Sends a NACK for `sequences` of `ssrc` (tests).
  func sendNack(ssrc: UInt32, sequences: [UInt16]) {
    queue.async { self.sendRtcp(Rtcp.genericNack(sender: Self.viewerSsrc, media: ssrc, sequences: sequences)) }
  }

  private func onVideoRtp(_ data: Data) {
    guard !Rtcp.isRtcp(data), let packet = RtpPacket(data), let codec = Self.payloadTypes[packet.payloadType] else { return }
    onVideoPacket?(packet)
    let now = Self.nowMs()
    let main = Self.isMain(packet.ssrc)
    let key = main ? UInt64(packet.payloadType) : 1 << 32 | UInt64(packet.ssrc)
    var stream = streams[key]
    if stream == nil || stream!.ssrc != packet.ssrc {
      stream = VideoStream(assembler: FrameAssembler(codec: codec), codec: codec, nack: NackTracker(), ssrc: packet.ssrc)
      streams[key] = stream
    }
    if main { lastVideoSsrc = packet.ssrc }
    stats.onPacket(bytes: data.count)
    stream!.nack.onPacket(packet.sequence)
    let assembler = stream!.assembler
    let before = assembler.droppedFrames
    let units = assembler.push(packet, nowMs: now)
    reception.dropped += assembler.droppedFrames - before
    deliver(stream!, units, now)
  }

  private func onAudioRtp(_ data: Data) {
    guard !Rtcp.isRtcp(data), let packet = RtpPacket(data), packet.payloadType == Self.opusPayloadType else { return }
    var (unwrapper, last) = audioOrder[packet.ssrc] ?? (Unwrapper(bits: 16), Int64.min)
    let sequence = unwrapper.unwrap(Int64(packet.sequence))
    audioOrder[packet.ssrc] = (unwrapper, max(last, sequence))
    // A late packet would play after the audio that followed it; dropping it costs 20 ms.
    guard sequence > last else { return }
    last = sequence
    if packet.ssrc == Self.mainAudioSsrc {
      onAudio?(packet.payload, packet.timestamp)
    } else {
      onAppAudio?(packet.ssrc, packet.payload, packet.timestamp)
    }
  }

  private func deliver(_ stream: VideoStream, _ units: [AccessUnit], _ now: Double) {
    let main = Self.isMain(stream.ssrc)
    for unit in units {
      stats.onFrame(rtpTimestamp: unit.timestamp, arrivalMs: now)
      let received = ReceivedUnit(unit: unit, codec: stream.codec, receivedMs: now)
      if main { onAccessUnit?(received) } else { onStreamUnit?(stream.ssrc, received) }
    }
    if stream.assembler.needKeyframe {
      if main { requestKeyframe(nowMs: now) } else { requestStreamKeyframe(stream.ssrc, nowMs: now) }
    }
  }

  private func requestStreamKeyframe(_ ssrc: UInt32, nowMs: Double) {
    guard withViewer({ lsv_video_open($0) }) == true, nowMs - (keyframeRequestMs[ssrc] ?? -.infinity) >= 250 else { return }
    keyframeRequestMs[ssrc] = nowMs
    sendRtcp(Rtcp.pli(sender: Self.viewerSsrc, media: ssrc))
  }

  private func requestKeyframe(nowMs: Double) {
    guard withViewer({ lsv_video_open($0) }) == true, nowMs - lastKeyframeRequestMs >= 250 else { return }
    lastKeyframeRequestMs = nowMs
    // Built here so it names a declared video SSRC before any video arrived (an SSRC of 0 would not
    // route to the video track beside the audio one).
    let pli = Rtcp.pli(sender: Self.viewerSsrc, media: lastVideoSsrc ?? Self.videoSsrcs.h264)
    sendRtcp(pli)
  }

  private func tick() {
    let now = Self.nowMs()
    let maxWait = min(300, max(30, rttMs * 1.5 + 10))
    for (_, stream) in streams {
      let missing = stream.nack.due(nowMs: now, rttMs: max(20, rttMs))
      if !missing.isEmpty { sendRtcp(Rtcp.genericNack(sender: Self.viewerSsrc, media: stream.ssrc, sequences: missing)) }
      reception.nacks += missing.count
      let expired = stream.assembler.expire(nowMs: now, maxWaitMs: maxWait)
      reception.dropped += expired.dropped
      deliver(stream, expired.units, now)
    }
  }

  private func sendStats() {
    for (_, stream) in streams { stats.addLost(stream.nack.takeDetected()) }
    let report = stats.report(nowMs: Self.nowMs())
    reception.gaps += report.lost
    reception.packets += report.receivedPackets
    reception.peakRiseMs = max(reception.peakRiseMs, report.delayGradientMs)
    if let data = try? JSONEncoder().encode(report) { send(LSP_CHANNEL_STATS, data, binary: false) }
  }

  private func startTimers() {
    let actions: [(Double, () -> Void)] = [
      (0.02, { [weak self] in self?.tick() }),
      (0.1, { [weak self] in self?.sendStats() }),
      (1.0, { [weak self] in _ = self?.sendControl(.ping(.init(t: Self.nowMs()))) }),
    ]
    for (interval, action) in actions {
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now() + interval, repeating: interval)
      timer.setEventHandler(handler: action)
      timer.resume()
      timers.append(timer)
    }
  }

  // MARK: - Plumbing

  private func sendRtcp(_ data: Data) {
    _ = withViewer { viewer in data.withUnsafeBytes { lsv_send_video_rtcp(viewer, $0.bindMemory(to: UInt8.self).baseAddress, data.count) } }
  }

  @discardableResult
  private func send(_ channel: lsp_channel, _ data: Data, binary: Bool) -> Bool {
    withViewer { viewer in data.withUnsafeBytes { lsv_send(viewer, channel, $0.bindMemory(to: UInt8.self).baseAddress, data.count, binary) } } ?? false
  }

  private func withViewer<T>(_ body: (OpaquePointer) -> T) -> T? {
    lock.lock()
    defer { lock.unlock() }
    guard !closed, let viewer else { return nil }
    return body(viewer)
  }

  static func nowMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000 }
}
