import Foundation

/// What the viewer asks to see: the whole desktop, one window, a Simulator or an Android phone.
public enum StreamSource: Codable, Equatable, Sendable, Validated {
  case display
  case simulator(udid: String)
  case window(windowId: Int)
  case android(serial: String)

  private enum Keys: String, CodingKey { case kind, udid, windowId, serial }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "display": self = .display
    case "simulator": self = .simulator(udid: try c.decode(String.self, forKey: .udid))
    case "window": self = .window(windowId: try c.decode(Int.self, forKey: .windowId))
    case "android": self = .android(serial: try c.decode(String.self, forKey: .serial))
    default: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown source kind")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case .display: try c.encode("display", forKey: .kind)
    case let .simulator(udid): try c.encode("simulator", forKey: .kind); try c.encode(udid, forKey: .udid)
    case let .window(id): try c.encode("window", forKey: .kind); try c.encode(id, forKey: .windowId)
    case let .android(serial): try c.encode("android", forKey: .kind); try c.encode(serial, forKey: .serial)
    }
  }

  var isValid: Bool {
    switch self {
    case .display: true
    case let .simulator(udid): !udid.isEmpty
    case let .window(id): id > 0
    case let .android(serial): serial.within(128, atLeast: 1)
    }
  }
}

public enum StreamLink: String, Codable, Sendable { case lan, direct, relay }

public struct WindowEntry: Codable, Equatable, Sendable, Validated {
  public var app: String
  /// The app's bundle id, which names its proxy app; absent from publishers that predate it.
  public var bundleId: String?
  /// Where it is (global points, y down), for the outline mode; absent from older publishers.
  public var frame: WindowFrame?
  public var id: Int
  public var title: String
  public init(app: String, id: Int, title: String, bundleId: String? = nil, frame: WindowFrame? = nil) {
    self.app = app; self.id = id; self.title = title; self.bundleId = bundleId; self.frame = frame
  }
  var isValid: Bool { app.within(200) && id > 0 && title.within(500) && (bundleId?.within(255) ?? true) && (frame?.isValid ?? true) }
}

public struct SimulatorEntry: Codable, Equatable, Sendable {
  public enum State: String, Codable, Sendable { case booted, booting, shutdown }
  public var name: String
  public var runtime: String
  public var state: State
  public var udid: String
  public init(name: String, runtime: String, state: State, udid: String) {
    self.name = name; self.runtime = runtime; self.state = state; self.udid = udid
  }
}

public struct AndroidEntry: Codable, Equatable, Sendable, Validated {
  public enum State: String, Codable, Sendable { case device, unauthorized, offline }
  public var model: String
  public var serial: String
  public var state: State
  public init(model: String, serial: String, state: State) { self.model = model; self.serial = serial; self.state = state }
  var isValid: Bool { model.within(200) && serial.within(128) }
}

public struct DeviceScreen: Codable, Equatable, Sendable, Validated {
  public var height, radius, width, x, y: Double
  public init(height: Double, radius: Double, width: Double, x: Double, y: Double) {
    self.height = height; self.radius = radius; self.width = width; self.x = x; self.y = y
  }
  var isValid: Bool {
    isPoints(height, positive: true) && isPoints(radius) && isPoints(width, positive: true) && isPoints(x) && isPoints(y)
  }
}

public struct DeviceBody: Codable, Equatable, Sendable, Validated {
  public struct Button: Codable, Equatable, Sendable {
    public enum Side: String, Codable, Sendable { case left, right, top }
    public var length, offset: Double
    public var side: Side
    public init(length: Double, offset: Double, side: Side) { self.length = length; self.offset = offset; self.side = side }
  }
  public struct Fold: Codable, Equatable, Sendable {
    public var height, hingeRadius: Double
    public var screen: DeviceScreen
    public var width: Double
    public init(height: Double, hingeRadius: Double, screen: DeviceScreen, width: Double) {
      self.height = height; self.hingeRadius = hingeRadius; self.screen = screen; self.width = width
    }
  }
  public struct HomeButton: Codable, Equatable, Sendable {
    public var diameter, y: Double
    public init(diameter: Double, y: Double) { self.diameter = diameter; self.y = y }
  }
  public var buttons: [Button]
  public var fold: Fold?
  public var height: Double
  public var homeButton: HomeButton?
  public var model: String
  public var radius: Double
  public var screen: DeviceScreen
  public var width: Double
  public init(buttons: [Button], fold: Fold?, height: Double, homeButton: HomeButton?, model: String, radius: Double,
              screen: DeviceScreen, width: Double) {
    self.buttons = buttons; self.fold = fold; self.height = height; self.homeButton = homeButton; self.model = model
    self.radius = radius; self.screen = screen; self.width = width
  }

  var isValid: Bool {
    buttons.count <= 16 && buttons.allSatisfy { isPoints($0.length) && isPoints($0.offset) }
      && (fold.map {
        isPoints($0.height, positive: true) && isPoints($0.hingeRadius) && $0.screen.isValid
          && isPoints($0.width, positive: true)
      } ?? true)
      && isPoints(height, positive: true)
      && (homeButton.map { isPoints($0.diameter) && isPoints($0.y) } ?? true)
      && model.within(200) && isPoints(radius) && screen.isValid && isPoints(width, positive: true)
  }
}

/// The viewer's limits on the picture; one left out is up to the publisher.
public struct StreamQuality: Codable, Equatable, Sendable, Validated {
  public var maxBitrate: Int?
  public var maxShortSide: Int?
  /// Pixels per point: 1 or 2.
  public var scale: Int?
  public init(maxBitrate: Int? = nil, maxShortSide: Int? = nil, scale: Int? = nil) {
    self.maxBitrate = maxBitrate; self.maxShortSide = maxShortSide; self.scale = scale
  }
  var isValid: Bool {
    (maxBitrate.map { (100_000...200_000_000).contains($0) } ?? true)
      && (maxShortSide.map { (240...4320).contains($0) } ?? true)
      && (scale.map { $0 == 1 || $0 == 2 } ?? true)
  }
}

/// 0..1 of the streamed picture.
public struct PictureRect: Codable, Equatable, Sendable, Validated {
  public var height, width, x, y: Double
  public init(height: Double, width: Double, x: Double, y: Double) { self.height = height; self.width = width; self.x = x; self.y = y }
  var isValid: Bool { isUnit(height) && isUnit(width) && isUnit(x) && isUnit(y) }
}
