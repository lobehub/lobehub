import Foundation

public enum PressPhase: String, Codable, Sendable { case down, up }

/// A message on the `input` or `pointer` DataChannel (protocol.ts `inputSchema`); `s` orders them.
public enum InputMessage: Equatable, Sendable {
  public struct Point: Codable, Equatable, Sendable { public var x, y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y } }
  public struct Touch: Codable, Equatable, Sendable {
    public enum Phase: String, Codable, Sendable { case down, move, up }
    public var phase: Phase
    public var points: [Point]
    public var s: Int
    public init(phase: Phase, points: [Point], s: Int = 0) { self.phase = phase; self.points = points; self.s = s }
  }
  public struct Mouse: Codable, Equatable, Sendable {
    public enum Button: String, Codable, Sendable { case left, right, middle }
    public var button: Button
    public var phase: PressPhase
    public var s: Int
    public var x, y: Double
    /// The streamed window the picture coordinates belong to; absent: the selected source.
    public var windowId: Int?
    public init(button: Button, phase: PressPhase, x: Double, y: Double, s: Int = 0, windowId: Int? = nil) {
      self.button = button; self.phase = phase; self.x = x; self.y = y; self.s = s; self.windowId = windowId
    }
  }
  public struct MouseMove: Codable, Equatable, Sendable {
    public var s: Int
    public var x, y: Double
    public var windowId: Int?
    public init(x: Double, y: Double, s: Int = 0, windowId: Int? = nil) { self.x = x; self.y = y; self.s = s; self.windowId = windowId }
  }
  public struct Wheel: Codable, Equatable, Sendable {
    /// A trackpad's: the fingers touch, move, lift. Apps bounce at an edge and swipe between pages by it.
    public enum Phase: String, Codable, Sendable { case began, changed, ended, cancelled, mayBegin }
    /// The scroll that coasts on after the fingers lift.
    public enum Momentum: String, Codable, Sendable { case began, changed, ended }
    public var dx, dy: Double
    /// Both absent: a mouse wheel.
    public var momentum: Momentum?
    public var phase: Phase?
    public var s: Int
    public var x, y: Double
    public var windowId: Int?
    public init(dx: Double, dy: Double, x: Double, y: Double, s: Int = 0, windowId: Int? = nil,
                phase: Phase? = nil, momentum: Momentum? = nil) {
      self.dx = dx; self.dy = dy; self.x = x; self.y = y; self.s = s; self.windowId = windowId
      self.phase = phase; self.momentum = momentum
    }
  }
  /// A trackpad gesture over the picture, as the viewer's Mac recognised it.
  public struct Gesture: Codable, Equatable, Sendable {
    /// The Dock's swipes (three or four fingers) the viewer's Mac takes in full screen: spaceSwipe
    /// follows the fingers between spaces (phases, `value`, `velocity`); missionControl and appExpose
    /// are what up and down open. spaceLeft and spaceRight are the View menu's, one whole swipe each.
    public enum Kind: String, Codable, Sendable {
      case magnify, rotate, smartMagnify, swipe, spaceSwipe, spaceLeft, spaceRight, missionControl, appExpose
    }
    public enum Phase: String, Codable, Sendable { case began, changed, ended, cancelled }
    public var kind: Kind
    /// magnify, rotate and spaceSwipe; the others are single events.
    public var phase: Phase?
    /// magnify: the change in scale (0.1 is 10% larger); rotate: degrees, counterclockwise;
    /// spaceSwipe: how far the fingers have gone, in spaces, toward the space on the right.
    public var value: Double?
    /// spaceSwipe ended: how fast they were going, spaces a second toward the right.
    public var velocity: Double?
    /// swipe: -1, 0 or 1 on each axis, as NSEvent's deltaX and deltaY.
    public var dx, dy: Double?
    public var s: Int
    public var x, y: Double
    public var windowId: Int?
    public init(kind: Kind, phase: Phase? = nil, value: Double? = nil, velocity: Double? = nil, dx: Double? = nil, dy: Double? = nil,
                x: Double, y: Double, s: Int = 0, windowId: Int? = nil) {
      self.kind = kind; self.phase = phase; self.value = value; self.velocity = velocity; self.dx = dx; self.dy = dy
      self.x = x; self.y = y; self.s = s; self.windowId = windowId
    }
  }
  public struct Key: Codable, Equatable, Sendable {
    /// `KeyboardEvent.code`: the physical key.
    public var code: String
    public var phase: PressPhase
    public var s: Int
    public var windowId: Int?
    public init(code: String, phase: PressPhase, s: Int = 0, windowId: Int? = nil) {
      self.code = code; self.phase = phase; self.s = s; self.windowId = windowId
    }
  }
  public struct DeviceButton: Codable, Equatable, Sendable {
    public enum Name: String, Codable, Sendable { case appSwitch, back, home, lock, siri, volumeDown, volumeUp }
    public var name: Name
    public var phase: PressPhase
    public var s: Int
    public init(name: Name, phase: PressPhase, s: Int = 0) { self.name = name; self.phase = phase; self.s = s }
  }

  case touch(Touch)
  case mouse(Mouse)
  case mouseMove(MouseMove)
  case wheel(Wheel)
  case gesture(Gesture)
  case key(Key)
  case button(DeviceButton)
}

extension InputMessage: Codable {
  public init(from decoder: Decoder) throws {
    let t = try decoder.container(keyedBy: AnyKey.self).decode(String.self, forKey: AnyKey("t"))
    switch t {
    case "touch": self = .touch(try .init(from: decoder))
    case "mouse": self = .mouse(try .init(from: decoder))
    case "mouse-move": self = .mouseMove(try .init(from: decoder))
    case "wheel": self = .wheel(try .init(from: decoder))
    case "gesture": self = .gesture(try .init(from: decoder))
    case "key": self = .key(try .init(from: decoder))
    case "button": self = .button(try .init(from: decoder))
    default: throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "unknown input \(t)"))
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: AnyKey.self)
    let (t, payload): (String, any Encodable) =
      switch self {
      case let .touch(p): ("touch", p)
      case let .mouse(p): ("mouse", p)
      case let .mouseMove(p): ("mouse-move", p)
      case let .wheel(p): ("wheel", p)
      case let .gesture(p): ("gesture", p)
      case let .key(p): ("key", p)
      case let .button(p): ("button", p)
      }
    try c.encode(t, forKey: AnyKey("t"))
    try payload.encode(to: encoder)
  }
}

private func validWindow(_ id: Int?) -> Bool { id.map { $0 > 0 && $0 <= Int(UInt32.max) } ?? true }

extension InputMessage: Validated {
  var isValid: Bool {
    switch self {
    case let .touch(p): (1...2).contains(p.points.count) && p.points.allSatisfy { isUnit($0.x) && isUnit($0.y) }
    case let .mouse(p): isUnit(p.x) && isUnit(p.y) && validWindow(p.windowId)
    case let .mouseMove(p): isUnit(p.x) && isUnit(p.y) && validWindow(p.windowId)
    case let .wheel(p): p.dx.isFinite && p.dy.isFinite && isUnit(p.x) && isUnit(p.y) && validWindow(p.windowId)
    case let .gesture(p):
      (p.value?.isFinite ?? true) && (p.velocity?.isFinite ?? true) && [p.dx, p.dy].allSatisfy { $0.map { (-1...1).contains($0) } ?? true }
        && isUnit(p.x) && isUnit(p.y) && validWindow(p.windowId)
    case let .key(p): p.code.within(32) && validWindow(p.windowId)
    case .button: true
    }
  }
}

/// The viewer's receiver report on the `stats` DataChannel (protocol.ts `statsSchema`).
public struct StatsReport: Codable, Equatable, Sendable, Validated {
  /// Change in one-way delay over the interval; positive means queues are growing.
  public var delayGradientMs: Double
  public var intervalMs: Double
  public var lost: Int
  public var receivedBytes: Int
  public var receivedPackets: Int
  public var t: String

  public init(delayGradientMs: Double, intervalMs: Double, lost: Int, receivedBytes: Int, receivedPackets: Int) {
    self.delayGradientMs = delayGradientMs; self.intervalMs = intervalMs; self.lost = lost
    self.receivedBytes = receivedBytes; self.receivedPackets = receivedPackets; t = "rx"
  }

  var isValid: Bool {
    t == "rx" && delayGradientMs.isFinite && intervalMs > 0 && lost >= 0 && receivedBytes >= 0
      && receivedPackets >= 0
  }
}

extension StreamProtocol {
  public static func parseInput(_ data: Data) -> InputMessage? { parse(InputMessage.self, data) }
  public static func parseStats(_ data: Data) -> StatsReport? { parse(StatsReport.self, data) }
}

extension InputMessage {
  /// The sender's sequence number (`s`), which orders the input and pointer channels.
  public var sequence: Int {
    switch self {
    case let .touch(p): p.s
    case let .mouse(p): p.s
    case let .mouseMove(p): p.s
    case let .wheel(p): p.s
    case let .gesture(p): p.s
    case let .key(p): p.s
    case let .button(p): p.s
    }
  }

  /// A copy stamped with sequence number `s`.
  public func sequenced(_ s: Int) -> InputMessage {
    switch self {
    case var .touch(p): p.s = s; return .touch(p)
    case var .mouse(p): p.s = s; return .mouse(p)
    case var .mouseMove(p): p.s = s; return .mouseMove(p)
    case var .wheel(p): p.s = s; return .wheel(p)
    case var .gesture(p): p.s = s; return .gesture(p)
    case var .key(p): p.s = s; return .key(p)
    case var .button(p): p.s = s; return .button(p)
    }
  }

  /// The same input aimed at a streamed window (nil: the selected source); touch and buttons stay.
  public func aimed(at windowId: Int?) -> InputMessage {
    switch self {
    case var .mouse(p): p.windowId = windowId; return .mouse(p)
    case var .mouseMove(p): p.windowId = windowId; return .mouseMove(p)
    case var .wheel(p): p.windowId = windowId; return .wheel(p)
    case var .gesture(p): p.windowId = windowId; return .gesture(p)
    case var .key(p): p.windowId = windowId; return .key(p)
    case .touch, .button: return self
    }
  }

  /// The streamed window the input is aimed at; nil: the selected source.
  public var windowId: Int? {
    switch self {
    case let .mouse(p): p.windowId
    case let .mouseMove(p): p.windowId
    case let .wheel(p): p.windowId
    case let .gesture(p): p.windowId
    case let .key(p): p.windowId
    case .touch, .button: nil
    }
  }

  /// The wire discriminator (`t`).
  public var kind: String {
    switch self {
    case .touch: "touch"
    case .mouse: "mouse"
    case .mouseMove: "mouse-move"
    case .wheel: "wheel"
    case .gesture: "gesture"
    case .key: "key"
    case .button: "button"
    }
  }

  /// A pointer move: the only input that rides the lossy pointer channel.
  public var isMove: Bool {
    switch self {
    case .mouseMove: true
    case let .touch(p): p.phase == .move
    default: false
    }
  }
}

/// Keys the helper catches for the window in front and hands to it (SystemKeys), marked in the
/// event's source user data so its own tap lets them through. AppKit drops a key posted to an app
/// with the auto-repeat flag set, so a held key's repeat goes without the flag, under its own mark.
public enum RepostedKey {
  public static let mark: Int64 = 0x4c4f4245 // 'LOBE'
  public static let repeatMark: Int64 = 0x4c4f4252 // 'LOBR'
}
