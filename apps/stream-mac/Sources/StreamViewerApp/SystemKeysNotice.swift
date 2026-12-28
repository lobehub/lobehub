import AppKit

/// Says so when this Mac keeps ⌘Tab and ⌘Space while streaming because LobeHub may not take them
/// from macOS, and leads to the permission (the Electron viewer's SystemKeysNotice). It goes away
/// on its own once the keys are taken.
final class SystemKeysNotice: NSVisualEffectView {
  var onAllow: (() -> Void)?
  var onDismiss: (() -> Void)?
  private let detail = NSTextField(wrappingLabelWithString: "")

  init(name: String) {
    super.init(frame: .zero)
    material = .popover
    state = .active
    wantsLayer = true
    layer?.cornerRadius = 10
    translatesAutoresizingMaskIntoConstraints = false
    let icon = NSImageView(image: NSImage(systemSymbolName: "keyboard", accessibilityDescription: nil) ?? NSImage())
    let title = NSTextField(labelWithString: String(localized: "⌘Tab and ⌘Space still act on this Mac"))
    title.font = .systemFont(ofSize: 13, weight: .semibold)
    detail.stringValue = String(localized: "Allow LobeHub to use Input Monitoring and Accessibility so every shortcut, ⌘Tab and ⌘Space included, goes to \(name). LobeHub may need a restart afterwards.")
    detail.font = .systemFont(ofSize: 12)
    detail.textColor = .secondaryLabelColor
    let allow = NSButton(title: String(localized: "Allow"), target: self, action: #selector(allowed))
    allow.bezelColor = .controlAccentColor
    allow.keyEquivalent = ""
    let dismiss = NSButton(title: String(localized: "Dismiss"), target: self, action: #selector(dismissed))
    let buttons = NSStackView(views: [dismiss, allow])
    buttons.spacing = 8
    let text = NSStackView(views: [title, detail, buttons])
    text.orientation = .vertical
    text.alignment = .leading
    text.spacing = 6
    let row = NSStackView(views: [icon, text])
    row.alignment = .top
    row.spacing = 10
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
      row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
      row.topAnchor.constraint(equalTo: topAnchor, constant: 12),
      row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -12),
      widthAnchor.constraint(equalToConstant: 360),
    ])
  }

  required init?(coder: NSCoder) { nil }

  @objc private func allowed() { onAllow?() }
  @objc private func dismissed() { onDismiss?() }
}
