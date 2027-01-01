import Foundation

/// A message on the `control` DataChannel, in either direction (protocol.ts `controlSchema`).
public enum ControlMessage: Equatable, Sendable {
  public struct DropHover: Codable, Equatable, Sendable { public var x, y: Double }
  public struct DropTarget: Codable, Equatable, Sendable {
    public var app: String?
    public var droppable: Bool
    public var rect: PictureRect?
    public init(app: String? = nil, droppable: Bool, rect: PictureRect? = nil) { self.app = app; self.droppable = droppable; self.rect = rect }
  }
  /// Files dropped on the Remote Desktop picture, already copied into its LobeHub drive: the PC drops
  /// them from \\tsclient\LobeHub\<name> at x, y (pixels of the Remote Desktop session's screen).
  /// Its answer (rdp-dropped) carries the same id.
  public struct RdpDrop: Codable, Equatable, Sendable {
    public var id: Int
    public var names: [String]
    public var x, y: Int
    public init(id: Int, names: [String], x: Int, y: Int) { self.id = id; self.names = names; self.x = x; self.y = y }
    public static let maxNames = 1000
    private static let reserved = Set("\\/:*?\"<>|".unicodeScalars)

    /// One file or folder name in the drive, as Windows can open it there: no separator, dot folder,
    /// drive or stream colon, wildcard or control character to reach anything else with, at most 255
    /// UTF-16 units, and no trailing dot or space (Windows would drop it and open another name).
    public static func isDropName(_ name: String) -> Bool {
      guard name.within(255, atLeast: 1), name != ".", name != "..", !name.hasSuffix("."), !name.hasSuffix(" ") else { return false }
      return !name.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7f || reserved.contains($0) }
    }
  }
  /// The viewer's pointer left the Remote Desktop picture with the button held, at x, y (pixels of
  /// the session's screen, its edge): the PC catches the drag there. Answers: rdp-drag-files, then
  /// rdp-drag-copied once the files are in the viewer's LobeHub drive (.drag-out/<id>).
  public struct RdpDragOut: Codable, Equatable, Sendable {
    public var id: Int
    public var x, y: Int
    public init(id: Int, x: Int, y: Int) { self.id = id; self.x = x; self.y = y }
  }
  public struct RdpDragFiles: Codable, Equatable, Sendable {
    public struct File: Codable, Equatable, Sendable {
      public var folder: Bool
      public var name: String
      public var size: Double
      public init(name: String, size: Double, folder: Bool) { self.name = name; self.size = size; self.folder = folder }
      /// A name that stays inside the folder it is copied into: no separator, not . or .., no control.
      public var isSafe: Bool {
        name.within(1024, atLeast: 1) && name != "." && name != ".." && size >= 0
          && !name.unicodeScalars.contains { $0.value < 0x20 || "/\\:".unicodeScalars.contains($0) }
      }
    }
    public var files: [File]
    public var id: Int
    public init(id: Int, files: [File]) { self.id = id; self.files = files }
  }
  public struct RdpDragCopied: Codable, Equatable, Sendable {
    public var copied: Bool
    public var error: String?
    public var id: Int
    public init(id: Int, copied: Bool, error: String? = nil) { self.id = id; self.copied = copied; self.error = error }
  }
  /// Before signing in to Remote Desktop: the frame rate Windows composes the session at, 30 (its
  /// own) or 60. The PC answers with the same type, `set` saying whether that rate is in effect.
  public struct RdpFrameRate: Codable, Equatable, Sendable {
    public var fps: Int
    public var set: Bool?
    public init(fps: Int, set: Bool? = nil) { self.fps = fps; self.set = set }
  }
  public struct RdpDropped: Codable, Equatable, Sendable {
    public var dropped: Bool
    public var error: String?
    public var id: Int
    public init(dropped: Bool, error: String? = nil, id: Int) { self.dropped = dropped; self.error = error; self.id = id }
  }
  public struct Hello: Codable, Equatable, Sendable {
    public struct Decoders: Codable, Equatable, Sendable { public var h264, hevc: Bool }
    public struct Viewport: Codable, Equatable, Sendable { public var height, width: Int }
    public var android: Bool?
    /// The viewer trusts this Mac's changed identity key again: ask with the six digits.
    public var confirmCode: Bool?
    public var decoders: Decoders
    public var `protocol`: Int
    public var unattendedCredential: String?
    public var viewerName: String
    public var viewport: Viewport?
    /// The viewer can stream several windows at once (Windowing.swift).
    public var windows: Bool?
    /// The viewer takes RDP-UDP on an rdp-udp track (a Windows publisher adds one for it).
    public var rdpUdp: Bool?
    /// "pair": the viewer only pairs. It is asked about with the six digits and gets its credential;
    /// nothing is listed or streamed (protocol.ts hello.purpose).
    public var purpose: String?
  }
  public struct Select: Codable, Equatable, Sendable { public var source: StreamSource }
  public struct Audio: Codable, Equatable, Sendable {
    public var enabled: Bool
    public init(enabled: Bool) { self.enabled = enabled }
  }
  public struct Hinge: Codable, Equatable, Sendable { public var angle: Double }
  /// The viewer wants the streamed Mac's Dock shown while it has the desktop, auto-hide or not.
  public struct ShowDock: Codable, Equatable, Sendable {
    public var enabled: Bool
    public init(enabled: Bool) { self.enabled = enabled }
  }
  public struct Unlock: Codable, Equatable, Sendable { public var password: String }
  public struct Ping: Codable, Equatable, Sendable { public var t: Double
    public init(t: Double) { self.t = t } }
  public struct Sources: Codable, Equatable, Sendable {
    public struct Display: Codable, Equatable, Sendable {
      public var available: Bool
      public var reason: String?
      public init(available: Bool, reason: String? = nil) { self.available = available; self.reason = reason }
    }
    public var android: [AndroidEntry]?
    public var androidUnavailableReason: String?
    public var display: Display
    /// Follows `show-dock`; absent from publishers that predate it and from PCs.
    public var dock: Bool?
    /// True: files dragged out of the picture come to the viewer (pull on the files channel,
    /// DragOut.swift). Absent from publishers that cannot.
    public var dragOut: Bool?
    /// False: dropped files are not taken (a Windows PC whose publisher predates them). True from a
    /// Windows PC that takes them; absent from Macs, which all do.
    public var files: Bool?
    /// The publisher's platform (`win32` for a Windows PC); absent from Macs that predate it.
    public var platform: String?
    public var quality: Bool?
    /// From a Windows PC offering Remote Desktop: the account its sign-in starts with (the Microsoft
    /// account's email of who turned remote control on, or their Windows user name).
    public var rdpAccount: String?
    /// True from a Windows PC that sets the frame rate of its Remote Desktop sessions (rdp-frame-rate).
    public var rdpFrameRate: Bool?
    public var scale: Bool?
    public var simulators: [SimulatorEntry]
    public var simulatorsUnavailableReason: String?
    /// True: the publisher can stream several windows at once. False: it lists and streams no single
    /// windows (a Windows PC). Absent from publishers that predate it, which stream one at a time.
    public var windows: Bool?
    public init(display: Display, simulators: [SimulatorEntry], simulatorsUnavailableReason: String? = nil,
                quality: Bool? = true, scale: Bool? = true) {
      self.display = display; self.simulators = simulators
      self.simulatorsUnavailableReason = simulatorsUnavailableReason; self.quality = quality; self.scale = scale
    }
  }
  public struct Selected: Codable, Equatable, Sendable {
    public enum Codec: String, Codable, Sendable { case h264, hevc }
    public var codec: Codec
    public var height: Int
    public var source: StreamSource
    public var width: Int
    public init(codec: Codec, height: Int, source: StreamSource, width: Int) {
      self.codec = codec; self.height = height; self.source = source; self.width = width
    }
  }
  public struct DeviceBodyMessage: Codable, Equatable, Sendable {
    public var body: DeviceBody
    public var udid: String
    public init(body: DeviceBody, udid: String) { self.body = body; self.udid = udid }
  }
  public struct WindowTitle: Codable, Equatable, Sendable { public var window: WindowEntry
    public init(window: WindowEntry) { self.window = window } }
  public struct Windows: Codable, Equatable, Sendable {
    public enum LaunchFailure: String, Codable, Sendable { case missing, failed, noWindow, listFailed }
    /// Only launch-app replies carry these. Launches can finish out of order on a shared connection.
    public var launchBundleId: String?
    public var launchFailure: LaunchFailure?
    public var windows: [WindowEntry]
    /// The main display's frame (global points), to place the windows' frames on its picture.
    public var display: WindowFrame?
    public init(windows: [WindowEntry], display: WindowFrame? = nil) { self.windows = windows; self.display = display }
  }
  public struct EncoderReport: Codable, Equatable, Sendable {
    public var bitrate: Int
    public var link: StreamLink?
    /// Optional for older peers. The budget is session-wide, the video sample is the main source.
    public var ceiling: Int?
    public var networkType: String?
    public var lastCut: Cut?
    public var recoverySecondsAgo: Int?
    public var video: Video?
    public struct Cut: Codable, Equatable, Sendable {
      public var secondsAgo: Int
      public var gapPercent, riseMs: Double?
      public init(secondsAgo: Int, gapPercent: Double?, riseMs: Double?) {
        self.secondsAgo = secondsAgo; self.gapPercent = gapPercent; self.riseMs = riseMs
      }
    }
    public struct Video: Codable, Equatable, Sendable {
      public var inputFps, outputFps, outputBps, skipped, errors, keyframes: Int
      public var captureToOutputMs: Double?
      public init(inputFps: Int, outputFps: Int, outputBps: Int, skipped: Int, errors: Int, keyframes: Int,
                  captureToOutputMs: Double?) {
        self.inputFps = inputFps; self.outputFps = outputFps; self.outputBps = outputBps
        self.skipped = skipped; self.errors = errors; self.keyframes = keyframes
        self.captureToOutputMs = captureToOutputMs
      }
    }
    public init(bitrate: Int, link: StreamLink?) { self.bitrate = bitrate; self.link = link }
  }
  public struct Consent: Codable, Equatable, Sendable {
    /// `confirm-code`: still pending, and the person at the Mac compares the six digits.
    public enum State: String, Codable, Sendable { case pending, granted, denied, confirmCode = "confirm-code" }
    public var state: State
    public init(state: State) { self.state = state }
  }
  public struct BootProgress: Codable, Equatable, Sendable {
    public enum State: String, Codable, Sendable { case booting, booted, failed }
    public var state: State
    public var udid: String
    public init(state: State, udid: String) { self.state = state; self.udid = udid }
  }
  public struct UnattendedCredential: Codable, Equatable, Sendable {
    public var credential: String
    public init(credential: String) { self.credential = credential }
  }
  public struct ScreenLock: Codable, Equatable, Sendable {
    public var locked: Bool
    public init(locked: Bool) { self.locked = locked }
  }
  public struct Cursor: Codable, Equatable, Sendable {
    public var height, hotX, hotY: Double
    public var id: String
    public var png: String?
    public var sourceWidth, width: Double
    public init(height: Double, hotX: Double, hotY: Double, id: String, png: String?, sourceWidth: Double, width: Double) {
      self.height = height; self.hotX = hotX; self.hotY = hotY; self.id = id; self.png = png
      self.sourceWidth = sourceWidth; self.width = width
    }
  }
  public struct UnlockResult: Codable, Equatable, Sendable {
    public enum Outcome: String, Codable, Sendable {
      case unlocked
      case stillLocked = "still_locked"
      case notAllowed = "not_allowed"
    }
    public var outcome: Outcome
    public init(outcome: Outcome) { self.outcome = outcome }
  }
  public struct ErrorMessage: Codable, Equatable, Sendable { public var code, message: String
    public init(code: String, message: String) { self.code = code; self.message = message } }

  case dropHover(DropHover)
  case dropTarget(DropTarget)
  case rdpDrop(RdpDrop)
  case rdpDropped(RdpDropped)
  case rdpDragOut(RdpDragOut)
  case rdpDragFiles(RdpDragFiles)
  case rdpDragCopied(RdpDragCopied)
  case rdpFrameRate(RdpFrameRate)
  case hello(Hello)
  case select(Select)
  case listWindows
  case audio(Audio)
  case quality(StreamQuality)
  case bye
  case hinge(Hinge)
  case showDock(ShowDock)
  case unlock(Unlock)
  case ping(Ping)
  case pong(Ping)
  case sources(Sources)
  case selected(Selected)
  case deviceBody(DeviceBodyMessage)
  case windowTitle(WindowTitle)
  case windows(Windows)
  case encoder(EncoderReport)
  case consent(Consent)
  case bootProgress(BootProgress)
  case unattendedCredential(UnattendedCredential)
  case screenLock(ScreenLock)
  case cursor(Cursor)
  case unlockResult(UnlockResult)
  case error(ErrorMessage)
  case openWindow(WindowRef)
  case closeWindow(WindowRef)
  case focusWindow(WindowRef)
  case resizeWindow(ResizeWindow)
  case windowAction(WindowAction)
  case launchApp(AppRef)
  case quitApp(AppRef)
  case appIcon(AppRef)
  case appIconData(AppIconData)
  case appMenu(AppRef)
  case appMenuData(AppMenu)
  case menuAction(MenuAction)
  case windowStream(WindowStream)
  case windowOpened(WindowOpened)
  case windowClosed(WindowRef)
  case windowFrame(WindowFrameChanged)
  case windowPlacement(WindowPlacement)
  case appAudio(AppAudio)
}

extension ControlMessage: Codable {
  public init(from decoder: Decoder) throws {
    let type = try decoder.container(keyedBy: AnyKey.self).decode(String.self, forKey: AnyKey("type"))
    switch type {
    case "drop-hover": self = .dropHover(try .init(from: decoder))
    case "drop-target": self = .dropTarget(try .init(from: decoder))
    case "rdp-drop": self = .rdpDrop(try .init(from: decoder))
    case "rdp-dropped": self = .rdpDropped(try .init(from: decoder))
    case "rdp-drag-out": self = .rdpDragOut(try .init(from: decoder))
    case "rdp-drag-files": self = .rdpDragFiles(try .init(from: decoder))
    case "rdp-drag-copied": self = .rdpDragCopied(try .init(from: decoder))
    case "rdp-frame-rate": self = .rdpFrameRate(try .init(from: decoder))
    case "hello": self = .hello(try .init(from: decoder))
    case "select": self = .select(try .init(from: decoder))
    case "list-windows": self = .listWindows
    case "audio": self = .audio(try .init(from: decoder))
    case "quality": self = .quality(try .init(from: decoder))
    case "bye": self = .bye
    case "hinge": self = .hinge(try .init(from: decoder))
    case "show-dock": self = .showDock(try .init(from: decoder))
    case "unlock": self = .unlock(try .init(from: decoder))
    case "ping": self = .ping(try .init(from: decoder))
    case "pong": self = .pong(try .init(from: decoder))
    case "sources": self = .sources(try .init(from: decoder))
    case "selected": self = .selected(try .init(from: decoder))
    case "device-body": self = .deviceBody(try .init(from: decoder))
    case "window-title": self = .windowTitle(try .init(from: decoder))
    case "windows": self = .windows(try .init(from: decoder))
    case "encoder": self = .encoder(try .init(from: decoder))
    case "consent": self = .consent(try .init(from: decoder))
    case "boot-progress": self = .bootProgress(try .init(from: decoder))
    case "unattended-credential": self = .unattendedCredential(try .init(from: decoder))
    case "screen-lock": self = .screenLock(try .init(from: decoder))
    case "cursor": self = .cursor(try .init(from: decoder))
    case "unlock-result": self = .unlockResult(try .init(from: decoder))
    case "error": self = .error(try .init(from: decoder))
    case "open-window": self = .openWindow(try .init(from: decoder))
    case "close-window": self = .closeWindow(try .init(from: decoder))
    case "focus-window": self = .focusWindow(try .init(from: decoder))
    case "resize-window": self = .resizeWindow(try .init(from: decoder))
    case "window-action": self = .windowAction(try .init(from: decoder))
    case "launch-app": self = .launchApp(try .init(from: decoder))
    case "quit-app": self = .quitApp(try .init(from: decoder))
    case "app-icon": self = .appIcon(try .init(from: decoder))
    case "app-icon-data": self = .appIconData(try .init(from: decoder))
    case "app-menu": self = .appMenu(try .init(from: decoder))
    case "app-menu-data": self = .appMenuData(try .init(from: decoder))
    case "menu-action": self = .menuAction(try .init(from: decoder))
    case "window-stream": self = .windowStream(try .init(from: decoder))
    case "window-opened": self = .windowOpened(try .init(from: decoder))
    case "window-closed": self = .windowClosed(try .init(from: decoder))
    case "window-frame": self = .windowFrame(try .init(from: decoder))
    case "window-placement": self = .windowPlacement(try .init(from: decoder))
    case "app-audio": self = .appAudio(try .init(from: decoder))
    default:
      throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "unknown control type \(type)"))
    }
  }

  public var type: String {
    switch self {
    case .dropHover: "drop-hover"
    case .dropTarget: "drop-target"
    case .rdpDrop: "rdp-drop"
    case .rdpDropped: "rdp-dropped"
    case .rdpDragOut: "rdp-drag-out"
    case .rdpDragFiles: "rdp-drag-files"
    case .rdpDragCopied: "rdp-drag-copied"
    case .rdpFrameRate: "rdp-frame-rate"
    case .hello: "hello"
    case .select: "select"
    case .listWindows: "list-windows"
    case .audio: "audio"
    case .quality: "quality"
    case .bye: "bye"
    case .hinge: "hinge"
    case .showDock: "show-dock"
    case .unlock: "unlock"
    case .ping: "ping"
    case .pong: "pong"
    case .sources: "sources"
    case .selected: "selected"
    case .deviceBody: "device-body"
    case .windowTitle: "window-title"
    case .windows: "windows"
    case .encoder: "encoder"
    case .consent: "consent"
    case .bootProgress: "boot-progress"
    case .unattendedCredential: "unattended-credential"
    case .screenLock: "screen-lock"
    case .cursor: "cursor"
    case .unlockResult: "unlock-result"
    case .error: "error"
    case .openWindow: "open-window"
    case .closeWindow: "close-window"
    case .focusWindow: "focus-window"
    case .resizeWindow: "resize-window"
    case .windowAction: "window-action"
    case .launchApp: "launch-app"
    case .quitApp: "quit-app"
    case .appIcon: "app-icon"
    case .appIconData: "app-icon-data"
    case .appMenu: "app-menu"
    case .appMenuData: "app-menu-data"
    case .menuAction: "menu-action"
    case .windowStream: "window-stream"
    case .windowOpened: "window-opened"
    case .windowClosed: "window-closed"
    case .windowFrame: "window-frame"
    case .windowPlacement: "window-placement"
    case .appAudio: "app-audio"
    }
  }

  private var payload: (any Encodable)? {
    switch self {
    case let .dropHover(p): p
    case let .dropTarget(p): p
    case let .rdpDrop(p): p
    case let .rdpDropped(p): p
    case let .rdpDragOut(p): p
    case let .rdpDragFiles(p): p
    case let .rdpDragCopied(p): p
    case let .rdpFrameRate(p): p
    case let .hello(p): p
    case let .select(p): p
    case .listWindows, .bye: nil
    case let .audio(p): p
    case let .quality(p): p
    case let .hinge(p): p
    case let .showDock(p): p
    case let .unlock(p): p
    case let .ping(p), let .pong(p): p
    case let .sources(p): p
    case let .selected(p): p
    case let .deviceBody(p): p
    case let .windowTitle(p): p
    case let .windows(p): p
    case let .encoder(p): p
    case let .consent(p): p
    case let .bootProgress(p): p
    case let .unattendedCredential(p): p
    case let .screenLock(p): p
    case let .cursor(p): p
    case let .unlockResult(p): p
    case let .error(p): p
    case let .openWindow(p), let .closeWindow(p), let .focusWindow(p), let .windowClosed(p): p
    case let .resizeWindow(p): p
    case let .windowAction(p): p
    case let .launchApp(p), let .quitApp(p), let .appIcon(p), let .appMenu(p): p
    case let .appIconData(p): p
    case let .appMenuData(p): p
    case let .menuAction(p): p
    case let .windowStream(p): p
    case let .windowOpened(p): p
    case let .windowFrame(p): p
    case let .windowPlacement(p): p
    case let .appAudio(p): p
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: AnyKey.self)
    try c.encode(type, forKey: AnyKey("type"))
    try payload?.encode(to: encoder)
  }
}

extension ControlMessage: Validated {
  var isValid: Bool {
    if let windowing = windowingIsValid { return windowing }
    return switch self {
    case let .dropHover(p): isUnit(p.x) && isUnit(p.y)
    case let .dropTarget(p): (p.app?.within(256) ?? true) && (p.rect?.isValid ?? true)
    case let .rdpDrop(p):
      (0...Int(Int32.max)).contains(p.id) && (0...16_384).contains(p.x) && (0...16_384).contains(p.y)
        && (1...ControlMessage.RdpDrop.maxNames).contains(p.names.count) && p.names.allSatisfy(ControlMessage.RdpDrop.isDropName)
    case let .rdpDropped(p): (0...Int(Int32.max)).contains(p.id) && (p.error?.within(512) ?? true)
    case let .rdpDragOut(p): (0...Int(Int32.max)).contains(p.id) && (0...16_384).contains(p.x) && (0...16_384).contains(p.y)
    case let .rdpDragFiles(p): (0...Int(Int32.max)).contains(p.id) && p.files.count <= 1000 && p.files.allSatisfy(\.isSafe)
    case let .rdpDragCopied(p): (0...Int(Int32.max)).contains(p.id) && (p.error?.within(512) ?? true)
    case let .rdpFrameRate(p): p.fps == 30 || p.fps == 60
    case let .hello(p):
      (p.unattendedCredential?.within(128) ?? true) && p.viewerName.within(200) && (p.purpose == nil || p.purpose == "pair")
        && (p.viewport.map { (1...16_384).contains($0.height) && (1...16_384).contains($0.width) } ?? true)
    case let .select(p): p.source.isValid
    case .listWindows, .bye, .audio, .ping, .pong, .consent, .bootProgress, .screenLock, .unlockResult, .error: true
    case let .quality(p): p.isValid
    case let .hinge(p): p.angle.isFinite && (0...180).contains(p.angle)
    case let .unlock(p): p.password.within(512, atLeast: 1)
    case let .sources(p): p.android.map { $0.count <= 64 && $0.allSatisfy(\.isValid) } ?? true
    case let .selected(p): p.height > 0 && p.width > 0 && p.source.isValid
    case let .deviceBody(p): p.body.isValid && !p.udid.isEmpty
    case let .windowTitle(p): p.window.isValid
    case let .windows(p):
      (p.launchBundleId?.within(255, atLeast: 1) ?? true) && p.windows.count <= 500 && p.windows.allSatisfy(\.isValid)
    case let .encoder(p): p.bitrate > 0
    case let .unattendedCredential(p): p.credential.within(128)
    case let .cursor(p):
      p.height > 0 && p.height <= 512 && (0...512).contains(p.hotX) && (0...512).contains(p.hotY)
        && p.id.within(64, atLeast: 1) && (p.png?.within(262_144) ?? true)
        && p.sourceWidth > 0 && p.sourceWidth <= 65_536 && p.width > 0 && p.width <= 512
    default: true
    }
  }
}

extension StreamProtocol {
  /// A control message from the peer, or nil when it does not parse or breaks a limit.
  public static func parseControl(_ data: Data) -> ControlMessage? { parse(ControlMessage.self, data) }
}
