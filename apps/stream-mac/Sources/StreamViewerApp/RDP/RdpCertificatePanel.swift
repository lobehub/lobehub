import AppKit

/// Asks whether to trust a PC's Remote Desktop certificate this once, showing its SHA-256 fingerprint
/// to compare with the PC's. Cancel is the default: Return does not trust.
final class RdpCertificatePanel: NSView {
  var onAnswer: ((Bool) -> Void)?

  /// The fingerprint in lines of eight bytes, the way it reads against the PC's.
  static func lines(_ fingerprint: String) -> [String] {
    let bytes = fingerprint.split(separator: ":").map(String.init)
    return stride(from: 0, to: bytes.count, by: 8).map { bytes[$0..<min($0 + 8, bytes.count)].joined(separator: ":") }
  }

  init(name: String, fingerprint: String) {
    super.init(frame: .zero)
    let header = RdpSheet.header(symbol: "lock.shield", title: T("streaming.rdp.certificate", ["name": name]),
                                 note: T("streaming.rdp.verify"))

    let value = NSTextField(labelWithString: Self.lines(fingerprint).joined(separator: "\n"))
    value.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
    value.isSelectable = true
    value.alignment = .center
    value.translatesAutoresizingMaskIntoConstraints = false
    let box = NSView()
    box.wantsLayer = true
    box.layer?.cornerRadius = 8
    box.layer?.backgroundColor = NSColor.quaternaryLabelColor.cgColor
    box.addSubview(value)
    NSLayoutConstraint.activate([
      value.centerXAnchor.constraint(equalTo: box.centerXAnchor),
      value.topAnchor.constraint(equalTo: box.topAnchor, constant: 10),
      value.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -10),
    ])

    let trust = NSButton(title: T("streaming.rdp.trust"), target: self, action: #selector(trust))
    let cancel = NSButton(title: T("streaming.files.cancel"), target: self, action: #selector(cancel))
    cancel.keyEquivalent = "\r"
    for button in [trust, cancel] {
      button.controlSize = .large
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: 84).isActive = true
    }
    let spacer = NSView()
    spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let buttons = NSStackView(views: [spacer, trust, cancel])
    buttons.spacing = 10

    let stack = NSStackView(views: header + [box, buttons])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 10
    stack.setCustomSpacing(12, after: header[0])
    stack.setCustomSpacing(4, after: header[1])
    stack.setCustomSpacing(16, after: header[2])
    stack.setCustomSpacing(20, after: box)
    stack.edgeInsets = NSEdgeInsets(top: RdpSheet.inset, left: RdpSheet.inset, bottom: 20, right: RdpSheet.inset)
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    for view in [header[1], header[2], box, buttons] {
      view.widthAnchor.constraint(equalToConstant: RdpSheet.content).isActive = true
    }
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
      widthAnchor.constraint(equalToConstant: RdpSheet.width),
    ])
  }

  required init?(coder: NSCoder) { nil }

  // Escape is Cancel too (the default button already answers Return).
  override func cancelOperation(_ sender: Any?) { cancel() }

  @objc private func trust() { onAnswer?(true) }
  @objc private func cancel() { onAnswer?(false) }
}
