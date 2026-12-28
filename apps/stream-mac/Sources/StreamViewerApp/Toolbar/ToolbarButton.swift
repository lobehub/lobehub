import AppKit

/// One of the title bar's 28-point icon buttons (lobe-ui's ActionIcon): borderless, a tooltip
/// below, a soft fill while active, dimmed while disabled. A menu, when set, opens under it.
final class ToolbarButton: NSButton {
  var menuToShow: (() -> NSMenu?)?
  var onPress: (() -> Void)?
  var active = false { didSet { updateLook() } }
  override var isEnabled: Bool { didSet { updateLook() } }

  init(symbol: String, tooltip: String) {
    super.init(frame: NSRect(x: 0, y: 0, width: 28, height: 28))
    isBordered = false
    bezelStyle = .regularSquare
    imagePosition = .imageOnly
    wantsLayer = true
    layer?.cornerRadius = 6
    setSymbol(symbol)
    toolTip = tooltip
    setAccessibilityLabel(tooltip)
    target = self
    action = #selector(pressed)
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([widthAnchor.constraint(equalToConstant: 28), heightAnchor.constraint(equalToConstant: 28)])
    updateLook()
  }

  required init?(coder: NSCoder) { nil }

  func setSymbol(_ name: String) {
    image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
  }

  func setTooltip(_ text: String) {
    toolTip = text
    setAccessibilityLabel(text)
  }

  @objc private func pressed() {
    if let menu = menuToShow?() {
      menu.popUp(positioning: nil, at: NSPoint(x: 0, y: bounds.height + 4), in: self)
      return
    }
    onPress?()
  }

  private func updateLook() {
    contentTintColor = isEnabled ? (active ? .labelColor : .secondaryLabelColor) : .tertiaryLabelColor
    layer?.backgroundColor = active && isEnabled ? NSColor.quaternaryLabelColor.cgColor : nil
  }
}

/// The 8-point connection dot: green connected, amber connecting or reconnecting, grey ended.
final class ConnectionDot: NSView {
  var connection: ViewerToolbarState.Connection = .connecting { didSet { needsDisplay = true; toolTip = T("streaming.connection.\(connection.rawValue)") } }

  init() {
    super.init(frame: NSRect(x: 0, y: 0, width: 20, height: 28))
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([widthAnchor.constraint(equalToConstant: 20), heightAnchor.constraint(equalToConstant: 28)])
    setAccessibilityRole(.staticText)
    toolTip = T("streaming.connection.connecting")
  }

  required init?(coder: NSCoder) { nil }

  override func draw(_ dirtyRect: NSRect) {
    let color: NSColor = switch connection {
    case .connected: .systemGreen
    case .connecting, .reconnecting: .systemOrange
    case .ended: .tertiaryLabelColor
    }
    color.setFill()
    NSBezierPath(ovalIn: NSRect(x: (bounds.width - 8) / 2, y: (bounds.height - 8) / 2, width: 8, height: 8)).fill()
  }
}
