import AppKit
import StreamProtocol

/// The outline mode over the whole-screen picture (design "整屏模式和弹出"): a window gets an outline,
/// stronger the nearer the front it is, with its name at its top left and, for one that belongs to an
/// app, Pop Out at its top right. The windows come front first; each covers the ones behind it, as
/// on the other Mac.
///
/// While ⌥⌘ is held (`pointer`), only the window under the pointer is outlined, following it, and
/// clicks away from Pop Out go on to the picture; letting go of the keys hides it. From the toolbar
/// (`all`), every window is outlined at once until Esc or a click outside the buttons.
final class OutlineOverlay: NSView {
  enum Mode { case all, pointer }

  var onPopOut: ((WindowEntry) -> Void)?
  var onDismiss: (() -> Void)?
  private(set) var mode = Mode.all
  /// Front first.
  private var outlines: [(entry: WindowEntry, rect: CGRect)] = []
  private var headers: [(title: OutlineTitle, button: OutlinePopOut?)] = []
  private var hovered: Int?
  private var radius: CGFloat = 8

  static let headerHeight: CGFloat = 26
  static let headerInset: CGFloat = 8

  /// Where a window's frame (global points, y down) is on the picture drawn in `picture` (view
  /// points, y up), the picture showing `display`.
  static func rect(of frame: WindowFrame, display: WindowFrame, picture: CGRect) -> CGRect {
    let sx = picture.width / display.width, sy = picture.height / display.height
    let x = picture.minX + (frame.x - display.x) * sx
    let top = picture.maxY - (frame.y - display.y) * sy
    return CGRect(x: x, y: top - frame.height * sy, width: frame.width * sx, height: frame.height * sy)
  }

  /// The ids of the windows outlined now, front first.
  var outlined: [Int] { shown.map { outlines[$0].entry.id } }

  private var shown: [Int] {
    switch mode {
    case .all: Array(outlines.indices)
    case .pointer: hovered.map { [$0] } ?? []
    }
  }

  /// `windows` front first, as the other Mac lists them; `pointer` in this view's points.
  func show(_ windows: [WindowEntry], display: WindowFrame, picture: CGRect, mode: Mode = .all, at pointer: CGPoint? = nil) {
    self.mode = mode
    subviews.forEach { $0.removeFromSuperview() }
    outlines = windows.compactMap { entry in
      entry.frame.map { (entry, Self.rect(of: $0, display: display, picture: picture).intersection(picture)) }
    }.filter { !$0.1.isEmpty }
    // macOS 27 windows are rounded about 16 points; the picture is drawn smaller or larger.
    radius = max(4, min(16, 16 * picture.width / max(1, display.width)))
    headers = outlines.enumerated().map { index, outline in
      let title = OutlineTitle(entry: outline.entry)
      let button = outline.entry.bundleId == nil ? nil : OutlinePopOut(title: T("streaming.window.popOut")) { [weak self] in
        self?.popOut(outline.entry)
      }
      let above = outlines[..<index].map { $0.rect.insetBy(dx: -4, dy: -4) }
      let inner = outline.rect.insetBy(dx: Self.headerInset, dy: Self.headerInset)
      func strip(_ buttonWidth: CGFloat) -> CGRect? {
        OutlineLayout.header(in: inner, above: above, height: Self.headerHeight, minWidth: buttonWidth + (button == nil ? 0 : 8) + 64)
      }
      // Narrow: the button shrinks to its symbol before the name is given up.
      var found = strip(button?.fittingSize.width ?? 0)
      if found == nil, let button {
        button.compact = true
        found = strip(button.fittingSize.width)
      }
      if let strip = found {
        var titleWidth = strip.width
        if let button {
          let size = button.fittingSize
          button.frame = CGRect(x: strip.maxX - size.width, y: strip.midY - size.height / 2, width: size.width, height: size.height)
          addSubview(button)
          titleWidth -= size.width + 8
        }
        let size = title.fittingSize
        title.frame = CGRect(x: strip.minX, y: strip.midY - size.height / 2, width: min(size.width, titleWidth), height: size.height)
        addSubview(title)
      }
      return (title, button)
    }
    hovered = pointer.flatMap { OutlineLayout.hit($0, in: outlines.map(\.rect)) }
    restyle()
    isHidden = false
    needsDisplay = true
    // While held, the keys stay with the picture, which hears them let go.
    if mode == .all { window?.makeFirstResponder(self) }
  }

  /// The pointer is at `point` (this view's points).
  func point(at point: CGPoint) { hover(OutlineLayout.hit(point, in: outlines.map(\.rect))) }

  override var acceptsFirstResponder: Bool { true }
  override var isFlipped: Bool { false }

  /// The frontmost weighs 1, each one behind less; the one under the pointer weighs 1 too.
  private func weight(_ index: Int) -> CGFloat { index == hovered ? 1 : OutlineLayout.weight(depth: index) }

  private func restyle() {
    for (index, header) in headers.enumerated() {
      let hidden = mode == .pointer && index != hovered
      header.title.isHidden = hidden
      header.button?.isHidden = hidden
      let alpha = 0.45 + 0.55 * weight(index)
      header.title.alphaValue = alpha
      header.button?.alphaValue = alpha
      header.title.emphasized = index == hovered
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let context = NSGraphicsContext.current else { return }
    // Every window at once dims the rest of the picture; one under the pointer leaves it as it is.
    if mode == .all {
      NSColor.black.withAlphaComponent(0.3).setFill()
      bounds.fill()
    }
    let accent = NSColor.controlAccentColor
    // Each window only where the ones in front of it leave it showing, as on the other Mac.
    for index in shown {
      let outline = outlines[index]
      context.saveGraphicsState()
      for front in outlines[..<index] {
        let outside = NSBezierPath(rect: bounds)
        outside.append(NSBezierPath(roundedRect: front.rect, xRadius: radius, yRadius: radius))
        outside.windingRule = .evenOdd
        outside.addClip()
      }
      let w = weight(index)
      let lineWidth: CGFloat = index == 0 || index == hovered ? 2 : 1.5
      let path = NSBezierPath(roundedRect: outline.rect.insetBy(dx: lineWidth / 2, dy: lineWidth / 2), xRadius: radius, yRadius: radius)
      accent.withAlphaComponent((index == hovered ? 0.3 : 0.2) * w).setFill()
      path.fill()
      path.lineWidth = lineWidth
      accent.withAlphaComponent(0.3 + 0.7 * w).setStroke()
      path.stroke()
      context.restoreGraphicsState()
    }
  }

  override func updateTrackingAreas() {
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    super.updateTrackingAreas()
  }

  override func mouseMoved(with event: NSEvent) { point(at: convert(event.locationInWindow, from: nil)) }

  /// While held, only Pop Out takes clicks; the rest reach the picture underneath.
  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return mode == .pointer && hit === self ? nil : hit
  }
  override func mouseExited(with event: NSEvent) { hover(nil) }

  private func hover(_ index: Int?) {
    guard index != hovered else { return }
    hovered = index
    restyle()
    needsDisplay = true
  }

  private func popOut(_ entry: WindowEntry) {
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

/// A window's name over its outline: the app, then the window's own title.
final class OutlineTitle: NSView {
  private let label = NSTextField(labelWithString: "")
  var emphasized = false { didSet { needsDisplay = true } }

  init(entry: WindowEntry) {
    super.init(frame: .zero)
    let line = NSMutableParagraphStyle()
    line.lineBreakMode = .byTruncatingTail
    let text = NSMutableAttributedString(string: entry.app, attributes: [
      .font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.white, .paragraphStyle: line,
    ])
    if !entry.title.isEmpty, entry.title != entry.app {
      text.append(NSAttributedString(string: "  \(entry.title)", attributes: [
        .font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor.white.withAlphaComponent(0.75), .paragraphStyle: line,
      ]))
    }
    label.attributedStringValue = text
    label.lineBreakMode = .byTruncatingTail
    label.maximumNumberOfLines = 1
    label.usesSingleLineMode = true
    label.cell?.wraps = false
    label.translatesAutoresizingMaskIntoConstraints = false
    addSubview(label)
    NSLayoutConstraint.activate([
      label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
      label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
      label.centerYAnchor.constraint(equalTo: centerYAnchor),
      heightAnchor.constraint(equalToConstant: 24),
    ])
    label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
  }

  required init?(coder: NSCoder) { nil }

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func draw(_ dirtyRect: NSRect) {
    NSColor.black.withAlphaComponent(emphasized ? 0.82 : 0.68).setFill()
    NSBezierPath(roundedRect: bounds, xRadius: bounds.height / 2, yRadius: bounds.height / 2).fill()
  }
}

/// Pop Out on a window's outline: a filled accent capsule; just its symbol when space is short.
final class OutlinePopOut: NSButton {
  private let pressed: () -> Void
  private let label: String
  var compact = false {
    didSet {
      attributedTitle = NSAttributedString(string: compact ? "" : label, attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.white])
      imagePosition = compact ? .imageOnly : .imageLeading
      toolTip = compact ? label : nil
    }
  }

  init(title: String, pressed: @escaping () -> Void) {
    self.pressed = pressed
    label = title
    super.init(frame: .zero)
    self.title = title
    image = NSImage(systemSymbolName: "arrow.up.forward.app", accessibilityDescription: nil)
    imagePosition = .imageLeading
    imageHugsTitle = true
    isBordered = false
    bezelStyle = .regularSquare
    font = .systemFont(ofSize: 12, weight: .semibold)
    contentTintColor = .white
    attributedTitle = NSAttributedString(string: title, attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.white])
    target = self
    action = #selector(fire)
    wantsLayer = true
    layer?.backgroundColor = NSColor.controlAccentColor.cgColor
    layer?.cornerRadius = 12
  }

  required init?(coder: NSCoder) { nil }

  override var fittingSize: NSSize {
    let inner = super.fittingSize
    return NSSize(width: compact ? 28 : inner.width + 20, height: 24)
  }

  override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }

  @objc private func fire() { pressed() }
}
