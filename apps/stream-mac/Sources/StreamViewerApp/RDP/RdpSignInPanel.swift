import AppKit

/// What the sign-in card hands back: the Windows account, and the options under "Options".
struct RdpSignInChoice {
  var account: String
  var password: String
  var clipboard: Bool
  var folder: Bool
  var udp: Bool
  var fps60: Bool
}

/// What the Remote Desktop sign-in sheet shows: the account, one line on what signing in does, and
/// the less common choices folded under Options. Return connects, Escape cancels.
final class RdpSignInPanel: NSView {
  var onConnect: ((RdpSignInChoice) -> Void)?
  var onCancel: (() -> Void)?

  private static let width: CGFloat = 340
  private static let inset: CGFloat = 24

  private let account = NSTextField()
  private let password = NSSecureTextField()
  private let error = NSTextField(labelWithString: "")
  private let clipboard = NSButton(checkboxWithTitle: T("streaming.rdp.optClipboard"), target: nil, action: nil)
  private let folder = NSButton(checkboxWithTitle: T("streaming.rdp.optFolder"), target: nil, action: nil)
  private let udp = NSButton(checkboxWithTitle: T("streaming.rdp.optUdp"), target: nil, action: nil)
  private let fps = NSButton(checkboxWithTitle: T("streaming.rdp.optFps60"), target: nil, action: nil)
  private let options = NSStackView()
  // Holds the options; its height goes between 0 and theirs, with the sheet's, when Options is pressed.
  private let optionsBox = NSView()
  private lazy var optionsHeight = optionsBox.heightAnchor.constraint(equalToConstant: 0)
  private let disclosure = NSButton()

  init(name: String, account filledAccount: String, password filledPassword: String, udp udpOn: Bool, fps60: Bool) {
    super.init(frame: .zero)
    let icon = NSImageView(image: NSImage(systemSymbolName: "lock.desktopcomputer", accessibilityDescription: nil)
      ?? NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: nil) ?? NSImage())
    icon.symbolConfiguration = .init(pointSize: 26, weight: .regular)
    icon.contentTintColor = .secondaryLabelColor
    let title = NSTextField(labelWithString: T("streaming.rdp.signInTitle", ["name": name]))
    title.font = .systemFont(ofSize: 15, weight: .semibold)
    title.lineBreakMode = .byTruncatingMiddle
    let note = NSTextField(wrappingLabelWithString: T("streaming.rdp.signInNote"))
    note.font = .systemFont(ofSize: 12)
    note.textColor = .secondaryLabelColor
    note.preferredMaxLayoutWidth = Self.width - Self.inset * 2

    for (field, placeholder) in [(account as NSTextField, T("streaming.rdp.username")), (password, T("streaming.rdp.password"))] {
      field.placeholderString = placeholder
      field.bezelStyle = .roundedBezel
      field.controlSize = .large
      field.font = .systemFont(ofSize: 13)
    }
    account.stringValue = filledAccount
    password.stringValue = filledPassword
    password.target = self
    password.action = #selector(connect)

    error.font = .systemFont(ofSize: 12)
    error.textColor = .systemRed
    error.isHidden = true

    disclosure.title = T("streaming.rdp.options")
    disclosure.isBordered = false
    disclosure.font = .systemFont(ofSize: 12)
    disclosure.contentTintColor = .secondaryLabelColor
    disclosure.imagePosition = .imageLeading
    disclosure.imageHugsTitle = true
    disclosure.target = self
    disclosure.action = #selector(toggleOptions)
    setDisclosure(open: false)

    udp.state = udpOn ? .on : .off
    fps.state = fps60 ? .on : .off
    options.orientation = .vertical
    options.alignment = .leading
    options.spacing = 8
    options.edgeInsets = NSEdgeInsets(top: 10, left: 16, bottom: 0, right: 0)
    for box in [clipboard, folder, udp, fps] {
      box.font = .systemFont(ofSize: 12)
      options.addArrangedSubview(box)
    }
    options.alphaValue = 0
    options.translatesAutoresizingMaskIntoConstraints = false
    optionsBox.wantsLayer = true
    optionsBox.layer?.masksToBounds = true
    optionsBox.addSubview(options)
    NSLayoutConstraint.activate([
      options.topAnchor.constraint(equalTo: optionsBox.topAnchor),
      options.leadingAnchor.constraint(equalTo: optionsBox.leadingAnchor),
      options.trailingAnchor.constraint(equalTo: optionsBox.trailingAnchor),
      optionsHeight,
    ])

    let cancel = NSButton(title: T("streaming.files.cancel"), target: self, action: #selector(cancel))
    cancel.keyEquivalent = "\u{1b}"
    let connect = NSButton(title: T("streaming.rdp.signIn"), target: self, action: #selector(connect))
    connect.keyEquivalent = "\r"
    for button in [cancel, connect] {
      button.controlSize = .large
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: 84).isActive = true
    }
    let spacer = NSView()
    spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let buttons = NSStackView(views: [spacer, cancel, connect])
    buttons.spacing = 10

    let stack = NSStackView(views: [icon, title, note, account, password, error, disclosure, optionsBox, buttons])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 10
    stack.setCustomSpacing(12, after: icon)
    stack.setCustomSpacing(4, after: title)
    stack.setCustomSpacing(18, after: note)
    stack.setCustomSpacing(14, after: password)
    stack.setCustomSpacing(14, after: error)
    stack.setCustomSpacing(0, after: disclosure)
    stack.setCustomSpacing(20, after: optionsBox)
    stack.edgeInsets = NSEdgeInsets(top: Self.inset, left: Self.inset, bottom: 20, right: Self.inset)
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    let content = Self.width - Self.inset * 2
    for view in [title, note, account, password, error, optionsBox, buttons] as [NSView] {
      view.widthAnchor.constraint(equalToConstant: content).isActive = true
    }
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
      widthAnchor.constraint(equalToConstant: Self.width),
    ])
  }

  required init?(coder: NSCoder) { nil }

  /// The field to type in first: the empty one, else Return is all it takes.
  var firstField: NSView? { account.stringValue.isEmpty ? account : password.stringValue.isEmpty ? password : nil }

  private func setDisclosure(open: Bool) {
    disclosure.image = NSImage(systemSymbolName: open ? "chevron.down" : "chevron.right", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 9, weight: .semibold))
  }

  private var optionsOpen = false

  /// Options open and close smoothly: the sheet's height and theirs change together.
  @objc private func toggleOptions() {
    optionsOpen.toggle()
    setDisclosure(open: optionsOpen)
    let target = optionsOpen ? options.fittingSize.height : 0
    guard let window else { optionsHeight.constant = target; options.alphaValue = optionsOpen ? 1 : 0; return }
    var frame = window.frame
    let delta = target - optionsHeight.constant
    frame.size.height += delta
    frame.origin.y -= delta
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.22
      context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      context.allowsImplicitAnimation = true
      optionsHeight.animator().constant = target
      options.animator().alphaValue = optionsOpen ? 1 : 0
      window.animator().setFrame(frame, display: true)
    }
  }

  @objc private func cancel() {
    password.stringValue = ""
    onCancel?()
  }

  @objc private func connect() {
    let user = account.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !user.isEmpty, !password.stringValue.isEmpty else {
      error.stringValue = T("streaming.rdp.required")
      error.isHidden = false
      window?.makeFirstResponder(user.isEmpty ? account : password)
      return
    }
    let choice = RdpSignInChoice(account: user, password: password.stringValue, clipboard: clipboard.state == .on,
                                 folder: folder.state == .on, udp: udp.state == .on, fps60: fps.state == .on)
    password.stringValue = ""
    onConnect?(choice)
  }
}
