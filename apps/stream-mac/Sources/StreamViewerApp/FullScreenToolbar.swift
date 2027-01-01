import AppKit
import StreamProtocol

/// In full screen the other Mac's menu bar is at the top edge, so reaching the edge leaves it to that
/// menu bar. Resting there a moment and pushing on upward brings this window's toolbar down.
struct TopEdgePush {
  /// How long the pointer rests on the edge before pushing counts, and how far it has to push.
  static let dwellMs = 350.0
  static let pushPoints = 24.0
  private var arrivedMs: Double?
  private var pushed = 0.0

  /// `upward`: how far the pointing device moved up in this event, which goes on past the edge.
  mutating func moved(atTop: Bool, upward: Double, nowMs: Double) -> Bool {
    guard atTop else {
      arrivedMs = nil
      return false
    }
    guard let arrivedMs else {
      self.arrivedMs = nowMs
      pushed = 0
      return false
    }
    // The move that reached the edge often overshoots; only a push after the rest counts.
    guard nowMs - arrivedMs >= Self.dwellMs else { return false }
    pushed += max(0, upward)
    return pushed >= Self.pushPoints
  }
}

/// What full screen shows of this Mac. Under a camera notch the window stays below a band at the top,
/// where the pointer reaches no window: there this Mac's menu bar and the toolbar come down, as in any
/// full-screen app. Without a notch the other Mac's menu bar is at the top edge and this one's stays away.
enum FullScreenChrome {
  static func presentation(notched: Bool) -> NSApplication.PresentationOptions {
    notched ? [.fullScreen, .hideDock, .autoHideMenuBar] : [.fullScreen, .hideDock, .hideMenuBar]
  }

  /// The pointer (screen points, y up) is in the band above the window.
  static func inBand(pointerY: Double, windowTop: Double) -> Bool { pointerY >= windowTop }
}

/// The shortcuts full screen keeps on this Mac: every other key inside the picture goes to the other
/// one, and with the toolbar away these are the only way to reach this window.
enum FullScreenKeys {
  static let toolbar = "t"
  private static func arrow(_ key: Int) -> String { String(Character(UnicodeScalar(key)!)) }
  /// The View menu's items for the other Mac, under ⌃⌥ and an arrow.
  static let remote: [(title: String, gesture: InputMessage.Gesture.Kind, key: String)] = [
    ("streaming.menu.previousSpace", .spaceLeft, arrow(NSLeftArrowFunctionKey)),
    ("streaming.menu.nextSpace", .spaceRight, arrow(NSRightArrowFunctionKey)),
    ("streaming.menu.missionControl", .missionControl, arrow(NSUpArrowFunctionKey)),
    ("streaming.menu.appExpose", .appExpose, arrow(NSDownArrowFunctionKey)),
  ]

  static func staysLocal(_ event: NSEvent, fullScreen: Bool) -> Bool {
    guard fullScreen, event.type == .keyDown else { return false }
    let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
    let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
    if flags == [.control, .command] { return [toolbar, "f"].contains(key) }
    return flags == [.control, .option] && remote.contains { $0.key == key }
  }
}
