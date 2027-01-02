import AppKit

/// What covers the picture while there is none, as the Electron viewer's stage: a spinner and a
/// line while connecting, or a card with a title, what to do and buttons (approval, permissions,
/// the end of the session).
final class StageOverlay: NSView {
  struct Action {
    var title: String
    var primary = false
    var run: () -> Void
  }

  enum Stage {
    case progress(String)
    /// `code`: the code it ended with and its session, small and selectable, for whoever looks into it.
    /// `digits`: what the person here compares with another screen, large, right below the title.
    case card(title: String, detail: String?, steps: [String], actions: [Action], code: String? = nil,
              digits: String? = nil)
  }

  private let stack = NSStackView()
  private var runs: [() -> Void] = []

  init() {
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    wantsLayer = true
    layer?.backgroundColor = NSColor.black.withAlphaComponent(0.55).cgColor
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 10
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
      stack.widthAnchor.constraint(lessThanOrEqualToConstant: 420),
      stack.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 24),
    ])
    isHidden = true
  }

  required init?(coder: NSCoder) { nil }

  func show(_ stage: Stage?) {
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    runs = []
    guard let stage else { isHidden = true; return }
    isHidden = false
    switch stage {
    case let .progress(text):
      let spinner = NSProgressIndicator()
      spinner.style = .spinning
      spinner.controlSize = .small
      spinner.appearance = NSAppearance(named: .darkAqua)
      spinner.startAnimation(nil)
      stack.addArrangedSubview(spinner)
      stack.addArrangedSubview(label(text, size: 13, weight: .medium, color: .white))
    case let .card(title, detail, steps, actions, code, digits):
      stack.addArrangedSubview(label(title, size: 15, weight: .semibold, color: .white))
      if let digits {
        let field = label(digits, size: 34, weight: .semibold, color: .white)
        field.font = .monospacedDigitSystemFont(ofSize: 34, weight: .semibold)
        field.attributedStringValue = NSAttributedString(string: digits, attributes: [
          .font: field.font!, .foregroundColor: NSColor.white, .kern: 4,
          .paragraphStyle: { let p = NSMutableParagraphStyle(); p.alignment = .center; return p }(),
        ])
        field.setAccessibilityLabel(digits.replacingOccurrences(of: " ", with: ""))
        stack.setCustomSpacing(14, after: stack.arrangedSubviews.last!)
        stack.addArrangedSubview(field)
        stack.setCustomSpacing(14, after: field)
      }
      if let detail { stack.addArrangedSubview(label(detail, size: 13, weight: .regular, color: NSColor.white.withAlphaComponent(0.75))) }
      for (index, step) in steps.enumerated() {
        stack.addArrangedSubview(label("\(index + 1). \(step)", size: 13, weight: .regular, color: NSColor.white.withAlphaComponent(0.85)))
      }
      if let code {
        let field = label(code, size: 11, weight: .regular, color: NSColor.white.withAlphaComponent(0.55))
        field.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        field.isSelectable = true
        stack.addArrangedSubview(field)
      }
      guard !actions.isEmpty else { return }
      let row = NSStackView()
      row.spacing = 8
      for action in actions {
        let button = NSButton(title: action.title, target: self, action: #selector(pressed(_:)))
        button.bezelStyle = .push
        button.controlSize = .large
        button.appearance = NSAppearance(named: .darkAqua)
        if action.primary { button.keyEquivalent = "\r" }
        button.tag = runs.count
        runs.append(action.run)
        row.addArrangedSubview(button)
      }
      stack.setCustomSpacing(16, after: stack.arrangedSubviews.last!)
      stack.addArrangedSubview(row)
    }
  }

  @objc private func pressed(_ sender: NSButton) {
    guard runs.indices.contains(sender.tag) else { return }
    runs[sender.tag]()
  }

  private func label(_ text: String, size: CGFloat, weight: NSFont.Weight, color: NSColor) -> NSTextField {
    let field = NSTextField(wrappingLabelWithString: text)
    field.font = .systemFont(ofSize: size, weight: weight)
    field.textColor = color
    field.alignment = .center
    field.preferredMaxLayoutWidth = 420
    return field
  }
}
