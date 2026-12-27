import AppKit
import StreamProtocol

/// The outline mode over the whole-screen picture (design "整屏模式和弹出"): every window there gets
/// an outline and, for one that belongs to an app, a Pop Out button by its title bar. Esc or a click
/// anywhere else leaves it.
final class OutlineOverlay: NSView {
  var onPopOut: ((WindowEntry) -> Void)?
  var onDismiss: (() -> Void)?
  private var outlines: [(WindowEntry, CGRect)] = []

  /// Where a window's frame (global points, y down) is on the picture drawn in `picture` (view
  /// points, y up), the picture showing `display`.
  static func rect(of frame: WindowFrame, display: WindowFrame, picture: CGRect) -> CGRect {
    let sx = picture.width / display.width, sy = picture.height / display.height
    let x = picture.minX + (frame.x - display.x) * sx
    let top = picture.maxY - (frame.y - display.y) * sy
    return CGRect(x: x, y: top - frame.height * sy, width: frame.width * sx, height: frame.height * sy)
  }

  func show(_ windows: [WindowEntry], display: WindowFrame, picture: CGRect) {
    subviews.forEach { $0.removeFromSuperview() }
    outlines = windows.compactMap { entry in
      entry.frame.map { (entry, Self.rect(of: $0, display: display, picture: picture).intersection(picture)) }
    }.filter { !$0.1.isEmpty }
    for (entry, rect) in outlines where entry.bundleId != nil {
      let button = NSButton(title: String(localized: "Pop Out"), target: self, action: #selector(popOut(_:)))
      button.bezelStyle = .rounded
      button.controlSize = .small
      button.tag = entry.id
      button.sizeToFit()
      button.frame.origin = CGPoint(x: rect.maxX - button.frame.width - 8, y: rect.maxY - button.frame.height - 6)
      addSubview(button)
    }
    isHidden = false
    needsDisplay = true
    window?.makeFirstResponder(self)
  }

  override var acceptsFirstResponder: Bool { true }

  override func draw(_ dirtyRect: NSRect) {
    NSColor.black.withAlphaComponent(0.25).setFill()
    bounds.fill()
    for (_, rect) in outlines {
      NSColor.controlAccentColor.withAlphaComponent(0.18).setFill()
      rect.fill()
      let path = NSBezierPath(roundedRect: rect, xRadius: 8, yRadius: 8)
      path.lineWidth = 2
      NSColor.controlAccentColor.setStroke()
      path.stroke()
    }
  }

  @objc private func popOut(_ sender: NSButton) {
    guard let entry = outlines.first(where: { $0.0.id == sender.tag })?.0 else { return }
    onPopOut?(entry)
    dismiss()
  }

  override func mouseDown(with event: NSEvent) { dismiss() }

  override func keyDown(with event: NSEvent) {
    if event.keyCode == 53 { dismiss() } // Esc
  }

  func dismiss() {
    isHidden = true
    onDismiss?()
  }
}
