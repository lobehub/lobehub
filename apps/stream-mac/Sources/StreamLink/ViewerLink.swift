import Foundation

/// The local link between the helper, which holds the connection to a remote Mac, and a viewer app
/// showing it (design "代理 app"): a unix socket carrying length-prefixed frames,
/// `[u32 big-endian length][u8 kind][body]`, length counting kind and body.
public enum ViewerLinkFrame: Equatable, Sendable {
  /// A JSON object (`ViewerLinkMessage`).
  case message(Data)
  case video(ViewerLinkVideo)
  /// One Opus packet and its RTP timestamp.
  case audio(timestamp: UInt32, packet: Data)
  case clipboard(binary: Bool, data: Data)
  case rdp(Data)
  case files(binary: Bool, data: Data)
  /// An access unit of one streamed window (protocol `window-stream`), by its window id.
  case windowVideo(windowId: UInt32, video: ViewerLinkVideo)
  /// One RDP-UDP datagram (MS-RDPEUDP) of the main window's RDP connection, either way: the app
  /// relays FreeRDP's, the helper carries them on the stream's rdp-udp track.
  case rdpUdp(Data)

  public static let maxLength = 64 * 1024 * 1024
  /// The largest RDP-UDP datagram carried: RDP-UDP's MTU is at most 1232 bytes; the track takes 1400.
  public static let maxDatagram = 1400

  public func encoded() -> Data {
    var body = Data()
    let kind: UInt8
    switch self {
    case let .message(json): kind = 1; body = json
    case let .video(video): kind = 2; body = video.encoded()
    case let .audio(timestamp, packet): kind = 3; body.append(u32: timestamp); body.append(packet)
    case let .clipboard(binary, data): kind = 4; body.append(binary ? 1 : 0); body.append(data)
    case let .rdp(data): kind = 7; body = data
    case let .files(binary, data): kind = 5; body.append(binary ? 1 : 0); body.append(data)
    case let .windowVideo(windowId, video): kind = 6; body.append(u32: windowId); body.append(video.encoded())
    case let .rdpUdp(data): kind = 8; body = data
    }
    var out = Data(capacity: body.count + 5)
    out.append(u32: UInt32(body.count + 1))
    out.append(kind)
    out.append(body)
    return out
  }

  /// One frame from the head of `buffer`, removing it; nil until a whole frame is there. Throws on a
  /// frame that is malformed or longer than `maxLength`.
  public static func take(from buffer: inout Data) throws -> ViewerLinkFrame? {
    guard buffer.count >= 4 else { return nil }
    let start = buffer.startIndex
    let length = Int(buffer.u32(at: start))
    guard length >= 1, length <= maxLength else { throw ViewerLinkError.badFrame }
    guard buffer.count >= 4 + length else { return nil }
    let kind = buffer[start + 4]
    let body = Data(buffer[(start + 5)..<(start + 4 + length)])
    buffer.removeSubrange(start..<(start + 4 + length))
    switch kind {
    case 1: return .message(body)
    case 2: return .video(try ViewerLinkVideo(body))
    case 3:
      guard body.count >= 4 else { throw ViewerLinkError.badFrame }
      return .audio(timestamp: body.u32(at: body.startIndex), packet: Data(body.dropFirst(4)))
    case 4, 5:
      guard let flag = body.first else { throw ViewerLinkError.badFrame }
      let data = Data(body.dropFirst())
      return kind == 4 ? .clipboard(binary: flag == 1, data: data) : .files(binary: flag == 1, data: data)
    case 7:
      guard (5...16389).contains(body.count) else { throw ViewerLinkError.badFrame }
      return .rdp(body)
    case 6:
      guard body.count >= 4 else { throw ViewerLinkError.badFrame }
      return .windowVideo(windowId: body.u32(at: body.startIndex), video: try ViewerLinkVideo(Data(body.dropFirst(4))))
    case 8:
      guard (1...maxDatagram).contains(body.count) else { throw ViewerLinkError.badFrame }
      return .rdpUdp(body)
    default: throw ViewerLinkError.badFrame
    }
  }
}

public enum ViewerLinkError: Error { case badFrame }

/// One received access unit as the helper forwards it: the NAL units without start codes, parameter
/// sets included in stream order.
public struct ViewerLinkVideo: Equatable, Sendable {
  public enum Codec: UInt8, Sendable { case h264 = 0, h265 = 1 }
  public var codec: Codec
  public var key: Bool
  public var timestamp: UInt32
  public var nalUnits: [Data]

  public init(codec: Codec, key: Bool, timestamp: UInt32, nalUnits: [Data]) {
    self.codec = codec; self.key = key; self.timestamp = timestamp; self.nalUnits = nalUnits
  }

  func encoded() -> Data {
    var out = Data([codec.rawValue, key ? 1 : 0])
    out.append(u32: timestamp)
    for nal in nalUnits { out.append(u32: UInt32(nal.count)); out.append(nal) }
    return out
  }

  init(_ body: Data) throws {
    let b = [UInt8](body)
    guard b.count >= 6, let codec = Codec(rawValue: b[0]) else { throw ViewerLinkError.badFrame }
    self.codec = codec
    key = b[1] == 1
    timestamp = UInt32(b[2]) << 24 | UInt32(b[3]) << 16 | UInt32(b[4]) << 8 | UInt32(b[5])
    var nals: [Data] = []
    var offset = 6
    while offset < b.count {
      guard offset + 4 <= b.count else { throw ViewerLinkError.badFrame }
      let size = Int(UInt32(b[offset]) << 24 | UInt32(b[offset + 1]) << 16 | UInt32(b[offset + 2]) << 8 | UInt32(b[offset + 3]))
      offset += 4
      guard size > 0, offset + size <= b.count else { throw ViewerLinkError.badFrame }
      nals.append(Data(b[offset..<(offset + size)]))
      offset += size
    }
    nalUnits = nals
  }
}

/// The JSON frames. App → helper: `open`, `control`, `input`, `keyframe`. Helper → app: `state`,
/// `control`, `link`.
public struct ViewerLinkMessage: Codable, Equatable, Sendable {
  public var type: String
  /// open: the remote Mac.
  public var deviceId: String?
  /// open: connect through TURN only.
  public var relayOnly: Bool?
  /// open: false for an app that shows windows only (a proxy app), which gets no frames of the
  /// selected source; absent means true.
  public var main: Bool?
  /// state: opening, connecting, connected, ended.
  public var state: String?
  /// state ended: why.
  public var reason: String?
  /// state: the stream session, as the helper's log and the other computer's name it.
  public var sessionId: String?
  /// link: lan, direct or relay.
  public var link: String?
  /// control and input: the wire message, as JSON.
  public var message: JSONObject?
  /// pop-out (app → helper): the window to give its own app, the app it belongs to, and the Mac's
  /// name for that app's proxy.
  public var windowId: Int?
  public var bundleId: String?
  public var appName: String?
  public var name: String?
  /// pop-out: where the window's top left was in the viewer (screen points, AppKit's, y up), for
  /// its own window to start there.
  public var x: Double?
  public var y: Double?
  /// stats (helper → app): the stream's round trip, milliseconds.
  public var rttMs: Double?
  /// Local IPC only. These addresses describe the selected ICE pair as seen by the viewer.
  public var network: Network?
  public struct Network: Codable, Equatable, Sendable {
    public var local, remote, networkType: String?
    public var packets = 0, gaps = 0, nacks = 0, dropped = 0
    public var peakRiseMs = 0.0
    public init() {}
  }
  /// system-keys: app → helper, whether the window in front wants the system shortcuts, and the
  /// viewer's process they go to; helper → app, whether it has them, else `missing`.
  public var taken: Bool?
  public var pid: Int32?
  public var missing: String?
  /// system-keys (app → helper): the Dock's swipes too (the window is in full screen); they come back
  /// as dock-gesture, the input gesture in `message`.
  public var gestures: Bool?
  /// devices (helper → home page): the person's other computers; signedIn false when LobeHub is
  /// signed out. reason "unavailable": the list could not be read and none was shown yet.
  public var devices: [HomeDevice]?
  public var signedIn: Bool?
  /// open-viewer (home page → helper): open that computer's viewer straight into High Performance.
  public var rdp: Bool?
  /// open: trust the Mac's changed identity key again once both screens showed the same digits.
  public var retrust: Bool?
  /// identity (helper → app): `state` is verified, unsigned or changed; the six digits both screens
  /// show, once both ends signed.
  public var pairingCode: String?
  /// unlock-vault (helper → app): the Mac's saved login password, absent when none; unlock-vault-save
  /// (app → helper): the password to save under `name`.
  public var password: String?
  /// unlock-vault-saved (helper → app): whether the Vault took it.
  public var saved: Bool?

  public init(type: String, deviceId: String? = nil, relayOnly: Bool? = nil, main: Bool? = nil, state: String? = nil,
              reason: String? = nil, link: String? = nil, message: JSONObject? = nil, windowId: Int? = nil,
              bundleId: String? = nil, appName: String? = nil, name: String? = nil, taken: Bool? = nil, pid: Int32? = nil,
              missing: String? = nil, x: Double? = nil, y: Double? = nil, rttMs: Double? = nil, sessionId: String? = nil,
              devices: [HomeDevice]? = nil, signedIn: Bool? = nil, rdp: Bool? = nil, retrust: Bool? = nil,
              pairingCode: String? = nil, gestures: Bool? = nil, password: String? = nil, saved: Bool? = nil) {
    self.type = type; self.deviceId = deviceId; self.relayOnly = relayOnly; self.main = main; self.state = state
    self.reason = reason; self.link = link; self.message = message
    self.windowId = windowId; self.bundleId = bundleId; self.appName = appName; self.name = name
    self.taken = taken; self.pid = pid; self.missing = missing; self.x = x; self.y = y; self.rttMs = rttMs
    self.sessionId = sessionId
    self.devices = devices; self.signedIn = signedIn; self.rdp = rdp
    self.retrust = retrust; self.pairingCode = pairingCode
    self.gestures = gestures
    self.password = password; self.saved = saved
  }

  public func frame() -> ViewerLinkFrame { .message((try? JSONEncoder().encode(self)) ?? Data("{}".utf8)) }
}

/// A JSON object carried verbatim (a control or input message), re-encoded with its own keys.
public struct JSONObject: Codable, Equatable, Sendable {
  public let data: Data
  public init(_ data: Data) { self.data = data }
  public init(from decoder: Decoder) throws {
    let value = try decoder.singleValueContainer().decode(AnyJSON.self)
    data = (try? JSONSerialization.data(withJSONObject: value.value, options: [.fragmentsAllowed])) ?? Data("{}".utf8)
  }
  public func encode(to encoder: Encoder) throws {
    let object = (try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) ?? [String: Any]()
    var c = encoder.singleValueContainer()
    try c.encode(AnyJSON(object))
  }
}

private struct AnyJSON: Codable {
  let value: Any
  init(_ value: Any) { self.value = value }
  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() { value = NSNull() }
    else if let b = try? c.decode(Bool.self) { value = b }
    else if let n = try? c.decode(Double.self) { value = n }
    else if let s = try? c.decode(String.self) { value = s }
    else if let a = try? c.decode([AnyJSON].self) { value = a.map(\.value) }
    else { value = try c.decode([String: AnyJSON].self).mapValues(\.value) }
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch value {
    case is NSNull: try c.encodeNil()
    case let n as NSNumber where CFGetTypeID(n) == CFBooleanGetTypeID(): try c.encode(n.boolValue)
    case let n as NSNumber: try c.encode(n.doubleValue)
    case let s as String: try c.encode(s)
    case let a as [Any]: try c.encode(a.map(AnyJSON.init))
    case let o as [String: Any]: try c.encode(o.mapValues(AnyJSON.init))
    default: try c.encodeNil()
    }
  }
}

extension Data {
  mutating func append(u32 value: UInt32) { append(contentsOf: [UInt8(value >> 24), UInt8((value >> 16) & 0xff), UInt8((value >> 8) & 0xff), UInt8(value & 0xff)]) }
  func u32(at index: Index) -> UInt32 {
    UInt32(self[index]) << 24 | UInt32(self[index + 1]) << 16 | UInt32(self[index + 2]) << 8 | UInt32(self[index + 3])
  }
}
