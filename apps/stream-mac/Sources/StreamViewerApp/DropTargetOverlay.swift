import AppKit
import StreamProtocol

/// While files are dragged over the picture, what they would land in: the window under them edged
/// with a soft glow in the system's accent colour, or over the desktop a glow along the picture's
/// edges; and by the pointer a small tag in the system's material saying where they go. Nothing for a
/// target that only Downloads would get. Clicks and drags go through to the picture.
final class DropTargetOverlay: NSView {
  /// What the publisher said is under the files, nil before it answered.
  var target: ControlMessage.DropTarget? { didSet { update() } }
  /// Where the picture is drawn (view points), and the pointer over it.
  var picture = CGRect.zero { didSet { needsDisplay = true } }
  var pointer: CGPoint? { didSet { placeTag() } }

  private static let radius: CGFloat = 10
  private let pill = DropTag()

  override init(frame: NSRect) {
    super.init(frame: frame)
    isHidden = true
    pill.isHidden = true
    addSubview(pill)
  }

  required init?(coder: NSCoder) { nil }

  override var isFlipped: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func clear() {
    target = nil
    pointer = nil
    isHidden = true
  }

  private var box: CGRect? {
    guard let rect = target?.rect else { return nil }
    let box = DropTargetLayout.box(rect, picture: picture).intersection(picture)
    return box.isEmpty ? nil : box
  }

  private func update() {
    needsDisplay = true
    guard let target, target.droppable else { pill.isHidden = true; return }
    let app = target.app ?? ""
    let named = target.rect != nil && !app.isEmpty
    pill.show(named ? T("streaming.files.dropInto", ["app": app]) : T("streaming.files.dropOnDesktop"),
             symbol: named ? "doc.badge.arrow.up" : "desktopcomputer")
    pill.isHidden = false
    placeTag()
  }

  private func placeTag() {
    guard !pill.isHidden else { return }
    let size = pill.fittingSize(maxWidth: max(40, min(360, bounds.width - 64)))
    guard let origin = DropTargetLayout.tag(size: size, pointer: pointer, bounds: bounds) else { return }
    pill.frame = CGRect(origin: origin, size: size)
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let target, target.droppable, picture.width > 0 else { return }
    let accent = NSColor.controlAccentColor
    NSGraphicsContext.saveGraphicsState()
    NSBezierPath(rect: picture).addClip()
    if let box {
      // A thin line in the accent colour, a soft glow of it outside and a fainter one inside.
      glow(box, accent: accent, outside: 18, inside: 8, strength: 0.28)
      line(box, accent.withAlphaComponent(0.85))
    } else {
      // Over the desktop: the same light along the inside of the picture's edges.
      glow(picture, accent: accent, outside: 0, inside: 36, strength: 0.22, corner: 0)
      line(picture.insetBy(dx: 0.75, dy: 0.75), accent.withAlphaComponent(0.7), corner: 0)
    }
    NSGraphicsContext.restoreGraphicsState()
  }

  private func line(_ rect: CGRect, _ color: NSColor, corner: CGFloat = radius) {
    color.setStroke()
    let path = NSBezierPath(roundedRect: rect, xRadius: corner, yRadius: corner)
    path.lineWidth = 1.5
    path.stroke()
  }

  /// Rings one point apart fading out from the edge: a glow that needs no shadow or layer.
  private func glow(_ rect: CGRect, accent: NSColor, outside: Int, inside: Int, strength: CGFloat, corner: CGFloat = radius) {
    for (reach, sign) in [(outside, CGFloat(-1)), (inside, CGFloat(1))] where reach > 0 {
      for step in 1...reach {
        let fade = 1 - CGFloat(step) / CGFloat(reach + 1)
        let ring = rect.insetBy(dx: sign * CGFloat(step), dy: sign * CGFloat(step))
        guard ring.width > 0, ring.height > 0 else { break }
        let r = max(0, corner - sign * CGFloat(step))
        accent.withAlphaComponent(strength * fade * fade).setStroke()
        let path = NSBezierPath(roundedRect: ring, xRadius: r, yRadius: r)
        path.lineWidth = 1
        path.stroke()
      }
    }
  }
}

/// The tag by the pointer: the system's popover material, an icon in the accent colour, then where the
/// files go, light or dark with the system.
private final class DropTag: NSVisualEffectView {
  private static let font = NSFont.systemFont(ofSize: 13, weight: .semibold)
  private let icon = NSImageView()
  private let label = NSTextField(labelWithString: "")

  init() {
    super.init(frame: .zero)
    material = .popover
    blendingMode = .withinWindow
    state = .active
    wantsLayer = true
    layer?.cornerRadius = 9
    layer?.cornerCurve = .continuous
    layer?.borderWidth = 0.5
    layer?.borderColor = NSColor.separatorColor.cgColor
    label.font = Self.font
    label.textColor = .labelColor
    label.lineBreakMode = .byTruncatingTail
    icon.contentTintColor = .controlAccentColor
    icon.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 12, weight: .semibold)
    addSubview(icon)
    addSubview(label)
  }

  required init?(coder: NSCoder) { nil }

  func show(_ text: String, symbol: String) {
    label.stringValue = text
    icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
  }

  func fittingSize(maxWidth: CGFloat) -> CGSize {
    let iconSize = icon.image?.size ?? .zero
    let text = CGSize(width: min(ceil(label.intrinsicContentSize.width), maxWidth), height: ceil(label.intrinsicContentSize.height))
    let size = CGSize(width: 12 + iconSize.width + 6 + text.width + 12, height: max(text.height, iconSize.height) + 12)
    icon.frame = CGRect(x: 12, y: (size.height - iconSize.height) / 2, width: iconSize.width, height: iconSize.height)
    label.frame = CGRect(x: 12 + iconSize.width + 6, y: (size.height - text.height) / 2, width: text.width, height: text.height)
    return size
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    layer?.borderColor = NSColor.separatorColor.cgColor
  }
}

/// The overlay and the asking behind it, for one picture.
final class DropTargetPresenter {
  let overlay = DropTargetOverlay()
  /// Asks the publisher what is at a point (0..1 of the picture from its top left).
  var send: ((CGPoint) -> Void)?
  private var gate = DropHoverGate()

  /// Files are over the picture at `point`, the pointer at `location` (view points); `picture` is
  /// where the picture is drawn.
  func hover(_ point: CGPoint, at location: CGPoint, picture: CGRect) {
    overlay.picture = picture
    overlay.pointer = location
    switch gate.move(to: point, now: Date()) {
    case let .send(point): send?(point)
    case let .wait(delay):
      let generation = gate.generation
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
        guard let self, let point = self.gate.waited(generation: generation, now: Date()) else { return }
        self.send?(point)
      }
    case .none: break
    }
  }

  func answered(_ target: ControlMessage.DropTarget) {
    guard gate.answer(target) else { return }
    overlay.target = target
    overlay.isHidden = false
  }

  /// The files left the picture or were let go, or the picture changed under them.
  func end() {
    guard gate.hovering else { return }
    gate.end()
    overlay.clear()
  }
}
