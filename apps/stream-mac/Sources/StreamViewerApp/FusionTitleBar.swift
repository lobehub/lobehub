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

    /// The close button's centre (points from the window's top left) AppKit gives each (macOS 27).
    var closeCenter: CGPoint {
      switch self {
      case .plain: CGPoint(x: 16, y: 16)
      case .compact: CGPoint(x: 19, y: 20)
      case .unified: CGPoint(x: 26, y: 26)
      }
    }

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

  /// The title bar whose own buttons sit nearest the remote ones: the remote window most likely has
  /// it, and its buttons are drawn as that title bar's are (a toolbar window's are larger).
  /// `buttons` is the remote close-to-zoom frame from the window's top left, in remote points;
  /// `scale` local per remote.
  static func style(buttons: CGRect, scale: CGFloat, scaleY: CGFloat? = nil) -> Style {
    let close = CGPoint(x: (buttons.minX + buttons.height / 2) * scale, y: buttons.midY * (scaleY ?? scale))
    func distance(_ style: Style) -> CGFloat { hypot(style.closeCenter.x - close.x, style.closeCenter.y - close.y) }
    return Style.allCases.min { distance($0) < distance($1) } ?? .plain
  }

  /// Where each remote button's centre is (close, minimize, zoom; local points from the window's top
  /// left). The remote frame is the union of three square buttons, as far apart as that leaves them:
  /// macOS spaces them differently by window (20 points in a plain window, 23 beside a sidebar).
  static func centers(buttons: CGRect, scale: CGFloat, scaleY: CGFloat? = nil) -> [CGPoint] {
    let side = buttons.height, step = (buttons.width - side) / 2
    return (0..<3).map { CGPoint(x: (buttons.minX + side / 2 + CGFloat($0) * step) * scale, y: buttons.midY * (scaleY ?? scale)) }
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
