import AppKit

/// One of the toolbar's icon buttons, inside the glass capsule macOS draws around its group: borderless,
/// a soft fill while active, dimmed while disabled. A menu, when set, opens under it.
final class ToolbarButton: NSButton {
  var menuToShow: (() -> NSMenu?)?
  var onPress: (() -> Void)?
  var active = false { didSet { updateLook() } }
  override var isEnabled: Bool { didSet { updateLook() } }

  init(symbol: String, tooltip: String) {
    super.init(frame: NSRect(x: 0, y: 0, width: 32, height: 28))
    isBordered = false
    bezelStyle = .regularSquare
    imagePosition = .imageOnly
    wantsLayer = true
    layer?.cornerRadius = 14
    setSymbol(symbol)
    toolTip = tooltip
    setAccessibilityLabel(tooltip)
    target = self
    action = #selector(pressed)
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([widthAnchor.constraint(equalToConstant: 32), heightAnchor.constraint(equalToConstant: 28)])
    updateLook()
  }

  required init?(coder: NSCoder) { nil }

  func setSymbol(_ name: String) {
    image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 15, weight: .regular))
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

