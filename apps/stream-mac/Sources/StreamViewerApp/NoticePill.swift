import AppKit

/// A short line over the picture, as the Electron viewer's floating notices: a dark rounded pill at
/// the bottom, never in the way of the pointer.
final class NoticePill: NSView {
  private let label = NSTextField(labelWithString: "")

  init() {
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    wantsLayer = true
    layer?.backgroundColor = NSColor.black.withAlphaComponent(0.72).cgColor
    layer?.cornerRadius = 8
    layer?.cornerCurve = .continuous
    label.font = .systemFont(ofSize: 12, weight: .medium)
    label.textColor = .white
    label.lineBreakMode = .byTruncatingTail
    // The window keeps the remote window's size: a long line is cut short, never widening it.
    label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    label.translatesAutoresizingMaskIntoConstraints = false
    addSubview(label)
    NSLayoutConstraint.activate([
      label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
      label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
      label.topAnchor.constraint(equalTo: topAnchor, constant: 6),
      label.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -6),
    ])
    isHidden = true
  }

  required init?(coder: NSCoder) { nil }

  func show(_ text: String?) {
    label.stringValue = text ?? ""
    isHidden = text == nil
  }

  /// Clicks and drags go through to the picture.
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
