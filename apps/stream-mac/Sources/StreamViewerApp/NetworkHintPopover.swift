import AppKit

/// A weak-network hint under the toolbar item it is about: what is slow, what would help, and its
/// two buttons (design board stream-weak-network-hints, option B of both questions).
final class NetworkHintPopover: NSViewController {
  var onPrimary: (() -> Void)?
  var onSecondary: (() -> Void)?
  /// The text's width; the buttons widen the popover when their titles need more.
  static let textWidth: CGFloat = 280
  static let inset: CGFloat = 16

  private let heading: String
  private let detail: String
  private let secondaryTitle: String
  private let primaryTitle: String

  init(title: String, detail: String, secondary: String, primary: String) {
    heading = title
    self.detail = detail
    secondaryTitle = secondary
    primaryTitle = primary
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func loadView() {
    let title = NSTextField(labelWithString: heading)
    title.font = .systemFont(ofSize: 13, weight: .semibold)
    let body = NSTextField(wrappingLabelWithString: detail)
    body.font = .systemFont(ofSize: 12)
    body.textColor = .secondaryLabelColor
    body.isSelectable = false
    body.preferredMaxLayoutWidth = Self.textWidth
    let secondary = HomeStyle.button(secondaryTitle, symbol: nil, target: self, action: #selector(secondaryPressed))
    let primary = HomeStyle.button(primaryTitle, symbol: nil, primary: true, target: self, action: #selector(primaryPressed))
    // It comes unasked, maybe while someone types into the picture: Return must not act on it.
    primary.keyEquivalent = ""
    let buttons = NSStackView(views: [secondary, primary])
    buttons.spacing = 8
    let root = NSView()
    for part in [title, body, buttons] {
      part.translatesAutoresizingMaskIntoConstraints = false
      root.addSubview(part)
    }
    let inset = Self.inset
    NSLayoutConstraint.activate([
      title.topAnchor.constraint(equalTo: root.topAnchor, constant: 14),
      title.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: inset),
      title.trailingAnchor.constraint(lessThanOrEqualTo: root.trailingAnchor, constant: -inset),
      body.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 4),
      body.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: inset),
      body.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -inset),
      body.widthAnchor.constraint(greaterThanOrEqualToConstant: Self.textWidth),
      buttons.topAnchor.constraint(equalTo: body.bottomAnchor, constant: 14),
      buttons.leadingAnchor.constraint(greaterThanOrEqualTo: root.leadingAnchor, constant: inset),
      buttons.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -inset),
      buttons.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -inset),
    ])
    view = root
    preferredContentSize = root.fittingSize
  }

  /// The popover never takes the keyboard from the picture: its buttons work on a click without it.
  override func viewWillAppear() {
    super.viewWillAppear()
    (view.window as? NSPanel)?.becomesKeyOnlyIfNeeded = true
  }

  /// No button holds the keyboard: a Space typed for the picture must not press one.
  override func viewDidAppear() {
    super.viewDidAppear()
    view.window?.makeFirstResponder(nil)
  }

  @objc private func primaryPressed() { onPrimary?() }
  @objc private func secondaryPressed() { onSecondary?() }
}
