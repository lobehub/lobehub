import Foundation
import StreamProtocol

/// The one place that decides what a key becomes on the other computer, as the Electron viewer's
/// keyMapping.ts does (the same cases are tested in both).

/// The kind of keyboard a computer expects: a Mac's ⌘, or a PC's Ctrl and Windows key.
public enum KeyboardKind: Equatable, Sendable {
  case mac, windows, linux

  /// The publisher's `process.platform`; one that predates the field is a Mac.
  public init(publisher platform: String?) {
    switch platform {
    case nil, "darwin": self = .mac
    case "win32": self = .windows
    default: self = .linux
    }
  }
}

/// Which way keys cross: unchanged between two computers of the same kind, else from a Mac to a PC
/// or from a PC to a Mac. Linux types as Windows does (Ctrl shortcuts, a Super key).
public enum KeyRoute: Equatable, Sendable {
  case same, macToPc, pcToMac

  public init(local: KeyboardKind, remote: KeyboardKind) {
    if (local == .mac) == (remote == .mac) { self = .same } else { self = local == .mac ? .macToPc : .pcToMac }
  }

  public struct Choice: Equatable, Sendable {
    public var label: String
    public var mode: ModifierMode
  }

  /// The keyboard menu, as locale keys; nil where nothing is mapped.
  public var modifierChoices: (heading: String, choices: [Choice])? {
    switch self {
    case .macToPc:
      ("streaming.keyboard.commandSends", [.init(label: "streaming.keyboard.commandAsCtrl", mode: .translate),
                                           .init(label: "streaming.keyboard.commandAsWindows", mode: .keep)])
    case .pcToMac:
      ("streaming.keyboard.ctrlSends", [.init(label: "streaming.keyboard.ctrlAsCommand", mode: .translate),
                                        .init(label: "streaming.keyboard.ctrlAsCtrl", mode: .keep)])
    case .same: nil
    }
  }
}

/// What the shortcut key becomes on the other kind of computer. `translate`: the key each one copies
/// with (⌘ on a Mac, Ctrl on a PC) stands for the other's, so ⌘C copies on a PC. `keep`: each key
/// stays the key in its place, ⌘ the Windows key and Ctrl the Mac's Control.
public enum ModifierMode: String, Equatable, Sendable {
  case translate, keep
  public static let `default` = ModifierMode.translate
}

public struct KeyPress: Equatable, Sendable {
  public var code: String
  public var phase: PressPhase
  public init(code: String, phase: PressPhase) { self.code = code; self.phase = phase }
}

/// Keys as this Mac types them, turned into the keys to send for `route`. A Mac to a PC: Control,
/// Option and Shift pass through as Ctrl, Alt and Shift. With `translate` ⌘ holds Ctrl, so ⌘C
/// copies; ⌘Tab becomes Alt+Tab, with Alt held until ⌘ is let go so repeated Tabs cycle; ⌘Space
/// taps the Windows key, as Spotlight opens Start search. With `keep` ⌘ is the Windows key. Either
/// way the PC's Caps Lock follows the Mac's: a Mac only says on (key down) and off (key up), while
/// Windows toggles on each press, so the lock is pressed there whenever the state a key carries
/// differs from what the PC was last given. A PC to a Mac: Ctrl and the Windows key swap places.
public struct KeyMapper: Sendable {
  public let route: KeyRoute
  public let mode: ModifierMode

  private static let meta: Set<String> = ["MetaLeft", "MetaRight"]
  /// ⌘ becomes the right Ctrl, so the Mac's own Control key (left Ctrl) stays a key of its own on
  /// Windows and letting go of one does not release the other.
  private static let commandCtrl = "ControlRight"
  private static let switcherAlt = "AltLeft"
  private static let windowsKey = "MetaLeft"
  private static let pcToMacSwap = ["ControlLeft": "MetaLeft", "ControlRight": "MetaRight",
                                    "MetaLeft": "ControlLeft", "MetaRight": "ControlRight"]

  private var metaDown: Set<String> = []
  /// What ⌘ holds on Windows right now.
  private var holding: String?
  /// Keys whose key down was used up by a shortcut, so their key up goes nowhere either.
  private var swallowed: Set<String> = []
  /// The PC's Caps Lock as this viewer last set it; assumed off until the Mac says otherwise.
  private var pcCapsLock = false

  public init(route: KeyRoute = .same, mode: ModifierMode = .default) { self.route = route; self.mode = mode }

  /// The keys to send for one local key, in order; may be none. `capsLock`: the lock's state, from
  /// an event that says it.
  public mutating func map(_ code: String, _ phase: PressPhase, capsLock: Bool? = nil) -> [KeyPress] {
    switch route {
    case .same: return [.init(code: code, phase: phase)]
    case .pcToMac: return [.init(code: mode == .translate ? Self.pcToMacSwap[code] ?? code : code, phase: phase)]
    case .macToPc:
      var out = capsLock.map { syncCapsLock($0) } ?? []
      // The lock follows the state above; its own events, and a release without a state, add nothing.
      if code == "CapsLock" { return out }
      if mode == .translate { translated(&out, code, phase) } else { out.append(.init(code: code, phase: phase)) }
      return out
    }
  }

  /// Presses the PC's Caps Lock when the Mac's is not what the PC was last given.
  public mutating func syncCapsLock(_ on: Bool) -> [KeyPress] {
    guard route == .macToPc, on != pcCapsLock else { return [] }
    pcCapsLock = on
    return [.init(code: "CapsLock", phase: .down), .init(code: "CapsLock", phase: .up)]
  }

  /// Lets go of whatever the mapping itself holds down there, before it is replaced.
  public mutating func release() -> [KeyPress] {
    var out: [KeyPress] = []
    hold(&out, nil)
    metaDown = []
    swallowed = []
    return out
  }

  private mutating func hold(_ out: inout [KeyPress], _ code: String?) {
    guard holding != code else { return }
    if let holding { out.append(.init(code: holding, phase: .up)) }
    holding = code
    if let code { out.append(.init(code: code, phase: .down)) }
  }

  private mutating func translated(_ out: inout [KeyPress], _ code: String, _ phase: PressPhase) {
    if Self.meta.contains(code) {
      if phase == .down {
        if metaDown.isEmpty { hold(&out, Self.commandCtrl) }
        metaDown.insert(code)
      } else if metaDown.remove(code) != nil, metaDown.isEmpty {
        hold(&out, nil)
      }
      return
    }
    if phase == .up, swallowed.remove(code) != nil { return }
    // A held key repeats its key down: a shortcut already used up by the first one stays used up.
    if phase == .down, swallowed.contains(code) { return }
    if !metaDown.isEmpty, phase == .down {
      if code == "Space" {
        hold(&out, nil)
        out += [.init(code: Self.windowsKey, phase: .down), .init(code: Self.windowsKey, phase: .up)]
        swallowed.insert(code)
        return
      }
      if code == "Tab" { hold(&out, Self.switcherAlt) } else if holding == nil { hold(&out, Self.commandCtrl) }
    }
    out.append(.init(code: code, phase: phase))
  }
}

/// What ⌘ sends to a PC, kept for every computer this viewer streams: it follows the person's
/// habits, not the computer. Only a change from the default is stored.
public struct ModifierModePreference {
  static let key = "lobehub.streaming.modifier-mode"
  private let defaults: UserDefaults

  public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

  public func read() -> ModifierMode { defaults.string(forKey: Self.key) == ModifierMode.keep.rawValue ? .keep : .default }

  public func write(_ mode: ModifierMode) {
    if mode == .default { defaults.removeObject(forKey: Self.key) } else { defaults.set(mode.rawValue, forKey: Self.key) }
  }
}
