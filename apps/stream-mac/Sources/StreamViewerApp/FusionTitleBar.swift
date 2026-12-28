import AppKit

/// A fusion window's own title bar: this Mac's real close, minimize and zoom buttons, where the
/// remote window has its (macOS hides those from a capture and badges the spot). The window gets
/// the empty toolbar whose title bar puts the buttons at the remote ones' height, and its button
/// group moves sideways to their place. Pure, for tests.
enum FusionTitleBar {
  /// Where AppKit centres the buttons (points from the window's top) for each title bar, and the
  /// close button's left edge then (macOS 27).
  enum Style: CaseIterable, Equatable {
    case plain, compact, unified

    var buttonCenter: CGFloat {
      switch self {
      case .plain: 16
      case .compact: 20
      case .unified: 26
      }
    }

    var toolbarStyle: NSWindow.ToolbarStyle? {
      switch self {
      case .plain: nil
      case .compact: .unifiedCompact
      case .unified: .unified
      }
    }
  }

  /// The title bar whose buttons sit nearest the remote ones' height. `buttons` is the remote
  /// close-to-zoom frame from the window's top left, in remote points; `scale` local per remote.
  static func style(buttons: CGRect, scale: CGFloat) -> Style {
    let center = buttons.midY * scale
    return Style.allCases.min { abs($0.buttonCenter - center) < abs($1.buttonCenter - center) } ?? .plain
  }

  /// How far the button group moves right so the local close button's centre lands on the remote
  /// one's. The remote frame's first 16 points are its close button; `localClose` is where the
  /// local one is with no offset (from the window's left).
  static func offset(buttons: CGRect, scale: CGFloat, localClose: CGRect) -> CGFloat {
    (buttons.minX + 8) * scale - localClose.midX
  }
}

/// Hides the badge macOS draws in a captured window's title bar where its buttons are (it is part of
/// the picture): a capsule of the title bar's own colour, under this window's real buttons. Clicks
/// on it stay here; the badge is not the remote window's to get them.
final class BadgeCover: NSView {
  var color: NSColor? { didSet { needsDisplay = true } }

  override func draw(_ dirtyRect: NSRect) {
    guard let color else { return }
    color.setFill()
    NSBezierPath(roundedRect: bounds, xRadius: bounds.height / 2, yRadius: bounds.height / 2).fill()
  }

  override func mouseDown(with event: NSEvent) {}
  override func mouseUp(with event: NSEvent) {}
  override func rightMouseDown(with event: NSEvent) {}
}
