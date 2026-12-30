import Foundation

// The wire format of scrcpy-server (https://github.com/Genymobile/scrcpy, Apache-2.0), pinned to
// ScrcpyServer.version: the server refuses a client that announces another (scrcpyProtocol.ts).

enum Scrcpy {
  enum VideoCodec: String { case h264, h265 }

  enum Event: Equatable {
    case codec(VideoCodec)
    /// The server could not encode (`error`) or turned video off.
    case disabled(error: Bool)
    /// A new encoding session: the size changed (rotation) or the encoder was reset.
    case session(width: Int, height: Int)
    /// `config` packets hold parameter sets only, without a pts.
    case packet(config: Bool, key: Bool, pts: UInt64?, data: Data)
  }

  struct Corrupt: Error, CustomStringConvertible { var description: String }

  /// Splits the video socket's bytes into scrcpy's messages: the codec id (4 bytes), then 12-byte
  /// headers each followed, for a frame, by its payload; a session header has its top bit set.
  final class Demuxer {
    private static let session: UInt64 = 1 << 63, config: UInt64 = 1 << 62, keyFrame: UInt64 = 1 << 61
    private static let maxPacket = 1 << 24
    private enum State { case dummy, codec, header, payload(config: Bool, key: Bool, pts: UInt64?, size: Int) }
    private var buffer = Data()
    private var state: State

    init(dummyByte: Bool) { state = dummyByte ? .dummy : .codec }

    func push(_ chunk: Data) throws -> [Event] {
      buffer.append(chunk)
      var events: [Event] = []
      while true {
        switch state {
        case .dummy:
          guard take(1) != nil else { return events }
          state = .codec
        case .codec:
          guard let bytes = take(4) else { return events }
          let id = bytes.u32(0)
          if id == 0 || id == 1 { events.append(.disabled(error: id == 1)); return events }
          let codec: VideoCodec
          switch id {
          case 0x6832_3634: codec = .h264
          case 0x6832_3635: codec = .h265
          default: throw Corrupt(description: "scrcpy: unsupported video codec 0x\(String(id, radix: 16))")
          }
          events.append(.codec(codec))
          state = .header
        case .header:
          guard let header = take(12) else { return events }
          let flags = header.u64(0)
          if flags & Self.session != 0 {
            events.append(.session(width: Int(header.u32(4)), height: Int(header.u32(8))))
            continue
          }
          let size = Int(header.u32(8))
          guard size > 0, size <= Self.maxPacket else { throw Corrupt(description: "scrcpy: invalid packet length \(size)") }
          let config = flags & Self.config != 0
          state = .payload(config: config, key: flags & Self.keyFrame != 0, pts: config ? nil : flags & (Self.keyFrame - 1), size: size)
        case let .payload(config, key, pts, size):
          guard let data = take(size) else { return events }
          events.append(.packet(config: config, key: key, pts: pts, data: data))
          state = .header
        }
      }
    }

    private func take(_ count: Int) -> Data? {
      guard buffer.count >= count else { return nil }
      let taken = Data(buffer.prefix(count))
      buffer = Data(buffer.dropFirst(count))
      return taken
    }
  }

  /// The NAL units of an Annex-B byte stream (3- or 4-byte start codes), without them.
  static func splitAnnexB(_ data: Data) -> [Data] {
    let bytes = [UInt8](data)
    var starts: [(at: Int, length: Int)] = []
    var index = 0
    while index + 2 < bytes.count {
      if bytes[index] == 0, bytes[index + 1] == 0 {
        if bytes[index + 2] == 1 { starts.append((index, 3)); index += 3; continue }
        if bytes[index + 2] == 0, index + 3 < bytes.count, bytes[index + 3] == 1 { starts.append((index, 4)); index += 4; continue }
      }
      index += 1
    }
    return starts.enumerated().map { position, start in
      let end = position + 1 < starts.count ? starts[position + 1].at : bytes.count
      return Data(bytes[(start.at + start.length)..<end])
    }.filter { !$0.isEmpty }
  }

  static func isParameterSet(_ codec: VideoCodec, _ nal: Data) -> Bool {
    guard let first = nal.first else { return false }
    if codec == .h264 { return [7, 8].contains(first & 0x1f) }
    return (32...34).contains((first >> 1) & 0x3f)
  }

  /// NAL units as an AVCC access unit: each after its 4-byte big-endian length.
  static func avcc(_ nals: [Data]) -> Data {
    var out = Data()
    for nal in nals {
      out.appendU32(UInt32(nal.count))
      out.append(nal)
    }
    return out
  }

  // Control messages (client → server), byte layouts from scrcpy's app/src/control_msg.c.
  enum MotionAction: UInt8 { case down = 0, up = 1, move = 2 }
  enum KeyAction: UInt8 { case down = 0, up = 1 }
  /// scrcpy's ids for touches that do not come from a mouse.
  static let genericFinger: Int64 = -2, virtualFinger: Int64 = -3

  struct Position: Equatable {
    /// The video size the coordinates refer to: the server drops events for a size it no longer has.
    var width, height: Int
    var x, y: Double
  }

  private static func u16fp(_ value: Double) -> UInt16 { UInt16(min(0xffff, (min(1, max(0, value)) * 0x10000).rounded())) }
  private static func i16fp(_ value: Double) -> Int16 {
    Int16(max(-0x8000, min(0x7fff, (min(1, max(-1, value)) * 0x8000).rounded())))
  }

  private static func position(_ p: Position) -> Data {
    var out = Data()
    out.appendU32(UInt32(bitPattern: Int32(p.x.rounded())))
    out.appendU32(UInt32(bitPattern: Int32(p.y.rounded())))
    out.appendU16(UInt16(clamping: p.width))
    out.appendU16(UInt16(clamping: p.height))
    return out
  }

  static func touch(_ action: MotionAction, pointer: Int64, at p: Position, pressure: Double) -> Data {
    var out = Data([2, action.rawValue])
    out.appendU64(UInt64(bitPattern: pointer))
    out.append(position(p))
    out.appendU16(u16fp(pressure))
    // action_button and buttons stay 0: a finger, not a mouse.
    out.appendU32(0)
    out.appendU32(0)
    return out
  }

  static func keycode(_ action: KeyAction, _ keycode: UInt32, meta: UInt32 = 0) -> Data {
    var out = Data([0, action.rawValue])
    out.appendU32(keycode)
    out.appendU32(0) // repeat
    out.appendU32(meta)
    return out
  }

  /// Amounts in wheel clicks, as a fraction of 16 clicks.
  static func scroll(at p: Position, horizontal: Double, vertical: Double) -> Data {
    var out = Data([3])
    out.append(position(p))
    out.appendU16(UInt16(bitPattern: i16fp(horizontal / 16)))
    out.appendU16(UInt16(bitPattern: i16fp(vertical / 16)))
    out.appendU32(0) // buttons
    return out
  }

  /// Sets the phone's clipboard; with `paste` it also pastes into the focused field (any language).
  static func setClipboard(sequence: UInt64, text: String, paste: Bool) -> Data {
    let utf8 = Data(text.utf8)
    var out = Data([9])
    out.appendU64(sequence)
    out.append(paste ? 1 : 0)
    out.appendU32(UInt32(utf8.count))
    out.append(utf8)
    return out
  }

  /// Restarts the encoder: a new session header, parameter sets and a keyframe follow.
  static let resetVideo = Data([17])

  static func serverArguments(bitRate: Int, codec: VideoCodec, maxFps: Int, maxSize: Int, scid: String) -> [String] {
    [ScrcpyServer.version, "scid=\(scid)", "log_level=info", "tunnel_forward=true", "audio=false", "control=true",
     "send_device_meta=false", "video_codec=\(codec.rawValue)", "video_bit_rate=\(bitRate)", "max_size=\(maxSize)",
     "max_fps=\(maxFps)", "stay_awake=true", "clipboard_autosync=false"]
  }
}

extension Data {
  func u32(_ at: Int) -> UInt32 { self[startIndex + at..<startIndex + at + 4].reduce(0) { $0 << 8 | UInt32($1) } }
  func u64(_ at: Int) -> UInt64 { self[startIndex + at..<startIndex + at + 8].reduce(0) { $0 << 8 | UInt64($1) } }
  mutating func appendU16(_ v: UInt16) { append(contentsOf: [UInt8(v >> 8), UInt8(v & 0xff)]) }
  mutating func appendU32(_ v: UInt32) { append(contentsOf: (0..<4).reversed().map { UInt8(v >> (8 * UInt32($0)) & 0xff) }) }
  mutating func appendU64(_ v: UInt64) { append(contentsOf: (0..<8).reversed().map { UInt8(v >> (8 * UInt64($0)) & 0xff) }) }
}
