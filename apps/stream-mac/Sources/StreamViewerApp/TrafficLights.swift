import AppKit

/// Where the local close, minimize and zoom buttons go over a remote window's own (macOS badges
/// those while the window is captured): the badge covered with the title bar's colour, the buttons
/// spread as the remote ones are. Pure, for tests.
enum TrafficLightsLayout {
  /// How far the cover reaches past the remote buttons: the badge is about as large as they are.
  static let coverInset = CGSize(width: 6, height: 4)

  /// `buttons` from the remote window's top left in points, `scale` local points per remote point,
  /// `height` the local view's (origin bottom left). The cover and each button's frame.
  static func layout(buttons: CGRect, scale: CGFloat, height: CGFloat, buttonSize: CGSize) -> (cover: CGRect, buttons: [CGRect]) {
    let local = CGRect(x: buttons.minX * scale, y: height - buttons.maxY * scale, width: buttons.width * scale, height: buttons.height * scale)
    // As far apart as the remote ones, never overlapping.
    let step = max(buttonSize.width + 2, (local.width - buttonSize.width) / 2)
    let y = local.midY - buttonSize.height / 2
    let frames = (0..<3).map { CGRect(x: local.minX + CGFloat($0) * step, y: y, width: buttonSize.width, height: buttonSize.height) }
    let cover = local.union(frames[2]).insetBy(dx: -coverInset.width, dy: -coverInset.height)
    return (cover, frames)
  }

  static func color(hex: String?) -> NSColor? {
    guard let hex, hex.count == 7, hex.first == "#", let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
    return NSColor(srgbRed: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
                   blue: CGFloat(value & 0xff) / 255, alpha: 1)
  }
}

/// This Mac's own close, minimize and zoom buttons over a fusion window's picture, looking and
/// behaving as a window's: grey while it is in the back, the symbols while the pointer is over them.
final class TrafficLights: NSView {
  var onClose: (() -> Void)?
  var onMinimize: (() -> Void)?
  var onZoom: (() -> Void)?
  var background: NSColor = .windowBackgroundColor { didSet { needsDisplay = true } }

  private let close: NSButton
  private let minimize: NSButton
  private let zoom: NSButton
  private var hovering = false
  private var cover = CGRect.zero

  override init(frame: NSRect) {
    let mask: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
    close = NSWindow.standardWindowButton(.closeButton, for: mask)!
    minimize = NSWindow.standardWindowButton(.miniaturizeButton, for: mask)!
    zoom = NSWindow.standardWindowButton(.zoomButton, for: mask)!
    super.init(frame: frame)
    for (button, action) in [(close, #selector(closePressed)), (minimize, #selector(minimizePressed)), (zoom, #selector(zoomPressed))] {
      button.target = self
      button.action = action
      addSubview(button)
    }
    isHidden = true
  }

  required init?(coder: NSCoder) { nil }

  var buttonSize: CGSize { close.frame.size }

  /// Places them over the remote buttons; nil hides them (the window has none).
  func place(buttons: CGRect?, scale: CGFloat, in bounds: CGRect) {
    guard let buttons else { isHidden = true; return }
    let layout = TrafficLightsLayout.layout(buttons: buttons, scale: scale, height: bounds.height, buttonSize: buttonSize)
    frame = layout.cover
    cover = CGRect(origin: .zero, size: layout.cover.size)
    for (button, at) in zip([close, minimize, zoom], layout.buttons) {
      button.frame = at.offsetBy(dx: -layout.cover.minX, dy: -layout.cover.minY)
    }
    isHidden = false
    updateTrackingAreas()
    needsDisplay = true
  }

  override func draw(_ dirtyRect: NSRect) {
    background.setFill()
    NSBezierPath(roundedRect: cover, xRadius: cover.height / 2, yRadius: cover.height / 2).fill()
  }

  // Clicks in the cover stop here: what is under it is the badge, not the remote window.
  override func mouseDown(with event: NSEvent) {}
  override func mouseUp(with event: NSEvent) {}

  override func updateTrackingAreas() {
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
    super.updateTrackingAreas()
  }

  override func mouseEntered(with event: NSEvent) { setHovering(true) }
  override func mouseExited(with event: NSEvent) { setHovering(false) }

  private func setHovering(_ next: Bool) {
    hovering = next
    for button in [close, minimize, zoom] { button.needsDisplay = true }
  }

  /// AppKit asks the buttons' superview whether to draw their symbols (as a title bar does).
  @objc func _mouseInGroup(_ button: NSButton) -> Bool { hovering }

  @objc private func closePressed() { onClose?() }
  @objc private func minimizePressed() { onMinimize?() }
  @objc private func zoomPressed() { onZoom?() }
}
