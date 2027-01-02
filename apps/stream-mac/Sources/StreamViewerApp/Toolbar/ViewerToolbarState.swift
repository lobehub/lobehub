import StreamProtocol

/// What the viewer's title bar shows, as the Electron viewer's ViewerActions decides it: the actions
/// right of the source picker, in its order, with when each is enabled or lit. Pure, so the rules
/// are tested without a window.
public struct ViewerToolbarState: Equatable {
  public enum Connection: String, Sendable { case connecting, connected, reconnecting, ended }
  public enum Action: Equatable, Sendable { case fit, layers, rdp, rdpScale, sound, clipboard, back, home, recents, deviceFrame, fold, deviceButtons, keyboard, quality, stats }
  public enum WindowPicker: Equatable, Sendable { case hidden, shown(active: Bool) }
  public struct Item: Equatable, Sendable {
    public var action: Action
    public var enabled = true
    public var active = false
  }
  /// What the host said it follows; nil until it has said.
  public struct HostSupport: Equatable, Sendable {
    public var quality: Bool?
    public var scale: Bool?
    /// False: no dropped files (a Windows PC).
    public var files: Bool?
    /// False: no single windows to list or stream (a Windows PC).
    public var windows: Bool?
    public init(quality: Bool? = nil, scale: Bool? = nil, files: Bool? = nil, windows: Bool? = nil) {
      self.quality = quality; self.scale = scale; self.files = files; self.windows = windows
    }
  }
  public struct QualityGroup: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case maxShortSide, scale, maxBitrate }
    public var kind: Kind
    /// nil is Automatic.
    public var values: [Int?]
    public var selected: Int?
  }

  var windowsHost = false
  var rdpAvailable = false
  var rdpActive = false
  /// Remote Desktop draws every pixel of this Mac's screen (Sharp), or one per point (Fast).
  var rdpSharp = true
  public var source: StreamSource?
  public var connection: Connection = .connecting
  public var consentPending = false
  public var sound = false
  /// nil where sync is not offered at all (not a Mac viewer).
  public var clipboardSync: Bool?
  public var clipboardBusy = false
  public var quality = StreamQuality()
  public var sources = HostSupport()
  public var statsShown = false
  public var foldable = false
  public var unfolded = false
  public var bodyShown = true
  /// Every window of the whole screen outlined over it (the toolbar's All Windows).
  public var layersShown = false
  /// How keys cross to the publisher, and what ⌘ sends to a PC: the keyboard menu's.
  public var keyRoute = KeyRoute.same
  public var modifierMode = ModifierMode.default

  public init() {}

  public static let resolutions = [1440, 1080, 720]
  public static let bitrates = [50, 25, 10, 5, 2].map { $0 * 1_000_000 }
  public static let scales = [2, 1]

  /// Live: the stream is up and something is shown.
  public var live: Bool { connection != .ended && source != nil }
  /// A Simulator or phone (Electron's `simulator`, which counts phones too).
  public var device: Bool {
    guard live, let source else { return false }
    return source.kind == .simulator || source.kind == .android
  }
  public var android: Bool { live && source?.kind == .android }
  public var syncOffered: Bool { clipboardSync != nil && !device }

  /// Dropped files are sent: a Mac takes them, a Windows PC not yet.
  public var takesFiles: Bool { sources.files != false }

  public var windowPicker: WindowPicker {
    // A PC streams its windows one by one only when it says so (Windows 11 22H2 and later); a Mac
    // that predates the field streams them too. In high-performance mode RDP shows the PC.
    let streamsWindows = windowsHost ? sources.windows == true : sources.windows != false
    guard streamsWindows, !rdpActive else { return .hidden }
    return switch source {
    case .display: .shown(active: false)
    case .window: .shown(active: true)
    default: .hidden
    }
  }

  public var items: [Item] {
    // High-performance mode (RDP) is a toggle beside Fit: on while the RDP picture is shown.
    // Its scale beside it: Sharp or Fast.
    if rdpActive {
      return [Item(action: .fit), Item(action: .rdp, active: true), Item(action: .rdpScale), Item(action: .stats, active: statsShown)]
    }
    var out: [Item] = [
      Item(action: .fit, enabled: live),
    ]
    if rdpAvailable { out.append(Item(action: .rdp, enabled: connection == .connected)) }
    // The windows' outlines are of the whole screen; a single window shown keeps the button, dimmed.
    if windowPicker != .hidden { out.append(Item(action: .layers, enabled: live && source == .display, active: layersShown)) }
    out += [
      Item(action: .sound, enabled: live, active: sound),
      Item(action: .clipboard, enabled: live && !clipboardBusy, active: live && syncOffered && clipboardSync == true),
    ]
    if android { out += [Item(action: .back), Item(action: .home), Item(action: .recents)] }
    if device, source?.kind == .simulator { out.append(Item(action: .deviceFrame, active: bodyShown)) }
    if device, foldable { out.append(Item(action: .fold, active: unfolded)) }
    if device { out.append(Item(action: .deviceButtons)) }
    // Between a Mac and a PC: what ⌘ sends there.
    if live, keyRoute != .same { out.append(Item(action: .keyboard)) }
    out.append(Item(action: .quality, enabled: live && !consentPending && sources.quality == true, active: qualityLimited))
    out.append(Item(action: .stats, active: statsShown))
    return out
  }

  public func item(_ action: Action) -> Item? { items.first { $0.action == action } }

  /// The device's buttons in its menu; a phone has Home in the title bar already.
  public var deviceButtons: [InputMessage.DeviceButton.Name] {
    android ? [.lock, .volumeUp, .volumeDown] : [.home, .lock, .volumeUp, .volumeDown]
  }

  /// The host predates the limits: the tooltip says to update LobeHub there.
  public var qualityOutdated: Bool { sources.quality == false }

  /// The desktop and windows open at a chosen size; a device's picture is its own.
  private var resizable: Bool { !device }
  private var scalable: Bool { resizable && sources.scale == true }

  public var qualityGroups: [QualityGroup] {
    var groups: [QualityGroup] = []
    if resizable { groups.append(.init(kind: .maxShortSide, values: [nil] + Self.resolutions, selected: quality.maxShortSide)) }
    if scalable { groups.append(.init(kind: .scale, values: [nil] + Self.scales, selected: quality.scale)) }
    groups.append(.init(kind: .maxBitrate, values: [nil] + Self.bitrates, selected: quality.maxBitrate))
    return groups
  }

  /// Sharp (2×) chosen where it applies: the one choice that sends more than automatic would, the
  /// others being ceilings (NetworkHint.qualityAuto).
  public var sharpChosen: Bool {
    live && !consentPending && sources.quality == true && scalable && quality.scale == 2
  }

  private var qualityLimited: Bool {
    guard live, !consentPending, sources.quality == true else { return false }
    return quality.maxBitrate != nil || (resizable && quality.maxShortSide != nil) || (scalable && quality.scale != nil)
  }
}
