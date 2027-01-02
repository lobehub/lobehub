import AppKit

/// The remote computer's maker, as a small mark before its name in the title bar: which system the
/// window controls, and so which keys it expects, is told at a glance.
enum PlatformLogo {
  enum Kind: CaseIterable { case mac, windows }

  /// `platform` as the publisher's sources give it; `known` once they arrived. Macs that predate the
  /// field send none.
  static func kind(platform: String?, known: Bool) -> Kind? {
    guard known else { return nil }
    switch platform {
    case nil, "darwin": return .mac
    case "win32": return .windows
    default: return nil
    }
  }

  /// A template image `size` points square, tinted by whatever shows it.
  static func image(_ kind: Kind, size: CGFloat = 14) -> NSImage {
    switch kind {
    case .mac:
      let symbol = NSImage(systemSymbolName: "apple.logo", accessibilityDescription: "Mac")?
        .withSymbolConfiguration(.init(pointSize: size, weight: .medium))
      if let symbol { return symbol }
      return NSImage(size: NSSize(width: size, height: size))
    case .windows:
      // Four panes on a 24-pt grid, as Windows draws its own mark: square, a thin gap between them.
      let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { rect in
        let s = rect.width / 24, pane: CGFloat = 9.6, gap: CGFloat = 1.6, origin: CGFloat = 1.6
        NSColor.black.setFill()
        for row in 0..<2 { for column in 0..<2 {
          let x = origin + CGFloat(column) * (pane + gap), y = origin + CGFloat(row) * (pane + gap)
          NSBezierPath(roundedRect: NSRect(x: x * s, y: y * s, width: pane * s, height: pane * s), xRadius: 0.8 * s, yRadius: 0.8 * s).fill()
        } }
        return true
      }
      image.isTemplate = true
      image.accessibilityDescription = "Windows"
      return image
    }
  }
}

/// The window's title, drawn here instead of by macOS: the remote computer's logo and name on the
/// first line, what is shown and how it is connected under them, starting where the logo starts.
/// macOS's own title cannot carry an image.
final class WindowTitleView: NSView {
  private let mark = NSImageView()
  private let title = NSTextField(labelWithString: "")
  private let subtitle = NSTextField(labelWithString: "")
  private var observers: [NSObjectProtocol] = []

  init() {
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    mark.imageScaling = .scaleProportionallyDown
    mark.isHidden = true
    title.font = .systemFont(ofSize: 15, weight: .bold)
    subtitle.font = .systemFont(ofSize: 12)
    for label in [title, subtitle] {
      label.lineBreakMode = .byTruncatingTail
      label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    }
    let first = NSStackView(views: [mark, title])
    first.spacing = 5
    first.alignment = .centerY
    let lines = NSStackView(views: [first, subtitle])
    lines.orientation = .vertical
    lines.alignment = .leading
    lines.spacing = 0
    lines.translatesAutoresizingMaskIntoConstraints = false
    addSubview(lines)
    NSLayoutConstraint.activate([
      mark.widthAnchor.constraint(equalToConstant: 14), mark.heightAnchor.constraint(equalToConstant: 14),
      lines.leadingAnchor.constraint(equalTo: leadingAnchor), lines.trailingAnchor.constraint(equalTo: trailingAnchor),
      lines.centerYAnchor.constraint(equalTo: centerYAnchor),
      heightAnchor.constraint(greaterThanOrEqualTo: lines.heightAnchor),
    ])
    updateColors(active: true)
  }

  required init?(coder: NSCoder) { nil }

  func show(title text: String, subtitle detail: String) {
    title.stringValue = text
    subtitle.stringValue = detail
    subtitle.isHidden = detail.isEmpty
    setAccessibilityLabel(detail.isEmpty ? text : "\(text), \(detail)")
  }

  func show(platform: String?, known: Bool) {
    let kind = PlatformLogo.kind(platform: platform, known: known)
    mark.image = kind.map { PlatformLogo.image($0) }
    mark.isHidden = kind == nil
  }

  /// Dimmed while the window is in the background, as macOS's own title is.
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    observers.forEach(NotificationCenter.default.removeObserver)
    observers = []
    guard let window else { return }
    for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
      observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.updateColors(active: window.isKeyWindow) }
      })
    }
    updateColors(active: window.isKeyWindow)
  }

  private func updateColors(active: Bool) {
    title.textColor = active ? .labelColor : .tertiaryLabelColor
    subtitle.textColor = active ? .secondaryLabelColor : .tertiaryLabelColor
    mark.contentTintColor = active ? .secondaryLabelColor : .tertiaryLabelColor
  }
}
