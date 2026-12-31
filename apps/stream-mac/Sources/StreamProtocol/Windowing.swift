import Foundation

// Multi-window messages (protocol.ts): a viewer that says `windows: true` in hello may stream several
// of the publisher's windows at once, each as its own SSRC on the one video track.

/// A window's frame in the publisher's global screen points (y down, as CGWindowList reports it).
public struct WindowFrame: Codable, Equatable, Sendable, Validated {
  public var height: Double
  public var width: Double
  public var x: Double
  public var y: Double
  public init(x: Double, y: Double, width: Double, height: Double) { self.x = x; self.y = y; self.width = width; self.height = height }
  var isValid: Bool {
    [x, y, width, height].allSatisfy(\.isFinite) && abs(x) <= 65_536 && abs(y) <= 65_536
      && width > 0 && width <= 65_536 && height > 0 && height <= 65_536
  }
}

extension ControlMessage {
  /// viewer → publisher: open-window, close-window, focus-window; publisher → viewer: window-closed.
  public struct WindowRef: Codable, Equatable, Sendable {
    public var windowId: Int
    /// open-window only. The viewer can composite a popup over its local desktop.
    public var alpha: Bool?
    public init(windowId: Int, alpha: Bool? = nil) { self.windowId = windowId; self.alpha = alpha }
  }
  /// viewer → publisher: the remote window takes this size in points.
  public struct ResizeWindow: Codable, Equatable, Sendable {
    public var height: Double
    public var width: Double
    public var windowId: Int
    public init(windowId: Int, width: Double, height: Double) { self.windowId = windowId; self.width = width; self.height = height }
  }
  /// viewer → publisher: what the window's title bar buttons do; close is ⌘W on the viewer.
  public struct WindowAction: Codable, Equatable, Sendable {
    public enum Action: String, Codable, Sendable { case close, minimize, zoom }
    public var action: Action
    public var windowId: Int
    public init(windowId: Int, action: Action) { self.windowId = windowId; self.action = action }
  }
  /// viewer → publisher: launch-app, quit-app (⌘Q on the viewer), app-icon.
  public struct AppRef: Codable, Equatable, Sendable {
    public var bundleId: String
    public init(bundleId: String) { self.bundleId = bundleId }
  }
  /// publisher → viewer: the app's icon as base64 PNG, for its proxy app.
  public struct AppIconData: Codable, Equatable, Sendable {
    public var bundleId: String
    public var png: String
    public init(bundleId: String, png: String) { self.bundleId = bundleId; self.png = png }
  }
  /// publisher → viewer: which SSRC carries the window, and its picture size in pixels.
  public struct WindowStream: Codable, Equatable, Sendable {
    public var codec: Selected.Codec
    public var height: Int
    public var ssrc: Int
    public var width: Int
    public var windowId: Int
    /// LZFSE compressed, row-major 8-bit alpha at video resolution. Absent means opaque.
    public var alpha: Data?
    public init(windowId: Int, ssrc: UInt32, codec: Selected.Codec, width: Int, height: Int, alpha: Data? = nil) {
      self.alpha = alpha
      self.windowId = windowId; self.ssrc = Int(ssrc); self.codec = codec; self.width = width; self.height = height
    }
  }
  /// publisher → viewer: a window of a streamed app appeared.
  public struct WindowOpened: Codable, Equatable, Sendable {
    public var frame: WindowFrame
    /// It belongs to this window (a menu, popover, panel).
    public var parentId: Int?
    public var window: WindowEntry
    /// The part of `frame` that is the window (a menu); the rest of its picture is room for a shadow.
    public var content: WindowFrame?
    public init(window: WindowEntry, frame: WindowFrame, parentId: Int? = nil, content: WindowFrame? = nil) {
      self.window = window; self.frame = frame; self.parentId = parentId; self.content = content
    }
  }
  /// publisher → viewer: where streamed windows are. `virtual`: on a display of their own, side by side;
  /// `in-place`: where they were (no virtual display), so hovering and scrolling may reach a window
  /// in front of the one meant.
  public struct WindowPlacement: Codable, Equatable, Sendable {
    public enum Mode: String, Codable, Sendable {
      case virtual
      case inPlace = "in-place"
    }
    public var mode: Mode
    public init(mode: Mode) { self.mode = mode }
  }
  /// publisher → viewer: someone is using the streamed Mac (`active`): windows are not raised or
  /// focused for the viewer meanwhile; its input still goes through.
  public struct PeerActivity: Codable, Equatable, Sendable {
    public var active: Bool
    public init(active: Bool) { self.active = active }
  }
  /// publisher → viewer: this audio SSRC carries that app's sound (its windows are streamed); its
  /// proxy app plays it.
  public struct AppAudio: Codable, Equatable, Sendable {
    public var bundleId: String
    public var ssrc: Int
    public init(bundleId: String, ssrc: Int) { self.bundleId = bundleId; self.ssrc = ssrc }
  }
  /// publisher → viewer: a streamed window moved or changed size.
  public struct WindowFrameChanged: Codable, Equatable, Sendable {
    public var frame: WindowFrame
    public var windowId: Int
    /// Its close, minimize and zoom buttons, from its top left in points: the viewer draws its own
    /// over them (macOS puts a screen-sharing badge there while it is captured). Absent when it has
    /// none or the publisher predates it.
    public var buttons: WindowFrame?
    /// Where macOS shows them while the window is captured, as a screen-sharing badge (some apps'
    /// own placement is undone meanwhile): what the viewer covers. Absent: where `buttons` are.
    public var badge: WindowFrame?
    /// The title bar's colour around them (#rrggbb), what the viewer covers the badge with.
    public var buttonsBackground: String?
    /// How round its corners are, in points: the viewer rounds its window as much, so no corner of
    /// the picture shows black.
    public var cornerRadius: Double?
    public init(windowId: Int, frame: WindowFrame, buttons: WindowFrame? = nil, badge: WindowFrame? = nil, buttonsBackground: String? = nil,
                cornerRadius: Double? = nil) {
      self.windowId = windowId; self.frame = frame; self.buttons = buttons; self.badge = badge; self.buttonsBackground = buttonsBackground
      self.cornerRadius = cornerRadius
    }
  }
}

extension ControlMessage {
  var windowingIsValid: Bool? {
    let windowId: (Int) -> Bool = { $0 > 0 && $0 <= Int(UInt32.max) }
    let bundleId: (String) -> Bool = { $0.within(255, atLeast: 1) }
    switch self {
    case let .openWindow(p), let .closeWindow(p), let .focusWindow(p), let .windowClosed(p): return windowId(p.windowId)
    case let .resizeWindow(p):
      return windowId(p.windowId) && p.width.isFinite && p.height.isFinite && p.width > 0 && p.height > 0
        && p.width <= 65_536 && p.height <= 65_536
    case let .windowAction(p): return windowId(p.windowId)
    case let .launchApp(p), let .quitApp(p), let .appIcon(p), let .appMenu(p): return bundleId(p.bundleId)
    case let .appMenuData(p):
      var budget = Self.menuItemLimit
      return bundleId(p.bundleId) && p.menus.count <= 64 && Self.menusAreValid(p.menus, budget: &budget)
    case let .menuAction(p):
      return bundleId(p.bundleId) && (1...Self.menuDepthLimit).contains(p.path.count) && p.path.allSatisfy { (0..<500).contains($0) }
        && p.title.within(300)
    case let .appIconData(p): return bundleId(p.bundleId) && p.png.within(524_288)
    case let .windowStream(p):
      return windowId(p.windowId) && (0...Int(UInt32.max)).contains(p.ssrc) && p.width > 0 && p.height > 0
        && (p.alpha.map { $0.count <= WindowAlpha.maxBytes && WindowAlpha.fits(p.width, p.height) } ?? true)
    case let .windowOpened(p): return p.window.isValid && p.frame.isValid && (p.parentId.map(windowId) ?? true) && (p.content?.isValid ?? true)
    case let .windowFrame(p):
      return windowId(p.windowId) && p.frame.isValid && (p.buttons?.isValid ?? true) && (p.badge?.isValid ?? true)
        && (p.buttonsBackground.map { $0.wholeMatch(of: /#[0-9a-f]{6}/) != nil } ?? true)
        && (p.cornerRadius.map { $0.isFinite && $0 >= 0 && $0 <= 100 } ?? true)
    case .windowPlacement, .peerActivity: return true
    case let .appAudio(p): return bundleId(p.bundleId) && (0...Int(UInt32.max)).contains(p.ssrc)
    default: return nil
    }
  }
}
