import AppKit
import StreamLink

/// The Computers tab: the selected computer on stage, its picture large, what opens it, and its apps.
/// Everything sits on one leading edge, the toolbar's tabs' (`insets`), so the page reads down one line.
final class HomeStage: NSView {
  var onOpenDesktop: ((HomeDevice) -> Void)?
  var onHighPerformance: ((HomeDevice) -> Void)?
  var onOpenApp: ((HomeApp) -> Void)?
  var onShowAppsFolder: (() -> Void)?
  /// The pairing banner: pair now, or never show it again for this computer.
  var onPair: ((HomeDevice) -> Void)?
  var onDismissPair: ((String) -> Void)?
  /// Whether the person dismissed the pairing banner of that computer.
  var pairDismissed: (String) -> Bool = { _ in false }
  /// Leading and trailing distance from the window's content edge.
  var insets: (leading: CGFloat, trailing: CGFloat) = (32, 32) {
    didSet { leadingEdge.constant = insets.leading; trailingEdge.constant = -insets.trailing }
  }

  private var computer: HomeComputer?
  private let stack = NSStackView()
  private var leadingEdge: NSLayoutConstraint!
  private var trailingEdge: NSLayoutConstraint!

  override init(frame: NSRect) {
    super.init(frame: frame)
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    leadingEdge = stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: insets.leading)
    trailingEdge = stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -insets.trailing)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: safeAreaLayoutGuide.topAnchor, constant: 20),
      leadingEdge, trailingEdge,
      stack.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -20),
    ])
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ computer: HomeComputer) {
    self.computer = computer
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    let device = computer.device

    let name = HomeStyle.label(device.name, size: 24, weight: .bold)
    name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    let line = [HomeStyle.status(device, connection: computer.lastConnection), HomeStyle.platformName(device.platform)]
      .compactMap { $0 }.joined(separator: " · ")
    let statusRow = NSStackView(views: [HomeStyle.dot(online: device.online), HomeStyle.label(line, color: .secondaryLabelColor)])
    statusRow.spacing = 6
    statusRow.alignment = .centerY
    let header = NSStackView(views: [name, statusRow])
    header.orientation = .vertical
    header.alignment = .leading
    header.spacing = 4
    stack.addArrangedSubview(header)

    if device.canStream, device.paired == false, !pairDismissed(device.id) {
      let banner = PairBanner(name: device.name)
      banner.onPair = { [weak self] in self?.onPair?(device) }
      banner.onDismiss = { [weak self] in
        self?.onDismissPair?(device.id)
        banner.removeFromSuperview()
      }
      stack.addArrangedSubview(banner)
      banner.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    }

    let picture = PictureView(cornerRadius: 12)
    picture.image = HomeStyle.picture(computer.thumbnail, platform: device.platform, name: device.name)
    picture.placeholder(symbol: HomeStyle.symbol(platform: device.platform, name: device.name), pointSize: 56, offsetY: -12)
    picture.dimmed = !device.canStream
    picture.layer?.borderWidth = 0.5
    picture.layer?.borderColor = NSColor.separatorColor.cgColor
    if computer.thumbnail == nil {
      let caption = HomeStyle.label(T("streaming.home.noPicture"), size: 12, color: .tertiaryLabelColor)
      picture.addSubview(caption)
      NSLayoutConstraint.activate([
        caption.centerXAnchor.constraint(equalTo: picture.centerXAnchor),
        caption.topAnchor.constraint(equalTo: picture.centerYAnchor, constant: 30),
      ])
    }
    stack.addArrangedSubview(picture)
    let fill = picture.widthAnchor.constraint(equalTo: stack.widthAnchor)
    fill.priority = .defaultHigh
    let fit = picture.heightAnchor.constraint(lessThanOrEqualTo: heightAnchor, multiplier: 0.56)
    NSLayoutConstraint.activate([
      fill, fit, picture.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor),
      picture.heightAnchor.constraint(equalTo: picture.widthAnchor, multiplier: 9.0 / 16.0),
    ])

    let actions = NSStackView()
    actions.spacing = 8
    actions.alignment = .centerY
    let open = HomeStyle.button(T("streaming.home.openDesktop"), symbol: "display", primary: true, target: self, action: #selector(openDesktop))
    open.isEnabled = device.canStream
    actions.addArrangedSubview(open)
    if computer.highPerformance {
      let fast = HomeStyle.button(T("streaming.home.highPerformance"), symbol: "bolt", target: self, action: #selector(highPerformance))
      fast.isEnabled = device.canStream
      actions.addArrangedSubview(fast)
    }
    let more = HomeStyle.button("", symbol: "ellipsis", target: self, action: #selector(showMore(_:)))
    more.setAccessibilityLabel(T("streaming.home.showAppsInFinder"))
    actions.addArrangedSubview(more)
    // An icon-only button is a circle the row's height.
    NSLayoutConstraint.activate([
      more.heightAnchor.constraint(equalTo: open.heightAnchor),
      more.widthAnchor.constraint(equalTo: more.heightAnchor),
    ])
    let spacer = NSView()
    spacer.setContentHuggingPriority(.init(1), for: .horizontal)
    actions.addArrangedSubview(spacer)
    let note = HomeStyle.unavailableNote(device)
    if note == nil, computer.apps.isEmpty {
      let hint = HomeStyle.label(T("streaming.home.noApps", ["name": device.name]), size: 12, color: .tertiaryLabelColor)
      hint.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      actions.addArrangedSubview(hint)
    }
    stack.addArrangedSubview(actions)
    actions.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    header.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true

    if let note {
      stack.addArrangedSubview(HomeStyle.label(note, color: .secondaryLabelColor))
    } else if !computer.apps.isEmpty {
      stack.addArrangedSubview(dock(computer.apps))
      stack.addArrangedSubview(HomeStyle.label(T("streaming.home.appsHint"), size: 11, color: .tertiaryLabelColor))
    }
  }

  private func dock(_ apps: [HomeApp]) -> NSView {
    let row = NSStackView()
    row.spacing = 4
    row.edgeInsets = NSEdgeInsets(top: 10, left: 14, bottom: 8, right: 14)
    for app in apps.prefix(8) {
      let tile = AppTile(app, iconSize: 46)
      tile.onClick = { [weak self] in self?.onOpenApp?(app) }
      row.addArrangedSubview(tile)
    }
    return HomeStyle.glass(row, cornerRadius: 22)
  }

  @objc private func openDesktop() { computer.map { onOpenDesktop?($0.device) } }
  @objc private func highPerformance() { computer.map { onHighPerformance?($0.device) } }

  @objc private func showMore(_ sender: NSButton) {
    let menu = NSMenu()
    menu.addItem(withTitle: T("streaming.home.showAppsInFinder"), action: #selector(showAppsFolder), keyEquivalent: "").target = self
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.maxY + 4), in: sender)
  }

  @objc private func showAppsFolder() { onShowAppsFolder?() }
}

/// "Pair while someone is at …": the one place this page asks for pairing, until paired or dismissed.
final class PairBanner: NSView {
  var onPair: (() -> Void)?
  var onDismiss: (() -> Void)?

  init(name: String) {
    super.init(frame: .zero)
    wantsLayer = true
    layer?.cornerRadius = 10
    layer?.cornerCurve = .continuous
    translatesAutoresizingMaskIntoConstraints = false
    let icon = NSImageView(image: NSImage(systemSymbolName: "key", accessibilityDescription: nil) ?? NSImage())
    icon.contentTintColor = .controlAccentColor
    icon.symbolConfiguration = .init(pointSize: 13, weight: .medium)
    icon.translatesAutoresizingMaskIntoConstraints = false
    let text = HomeStyle.label(T("streaming.home.pairBanner", ["name": name]))
    text.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    // A solid accent button inside the tinted banner, not glass on glass.
    let pair = NSButton(title: T("streaming.home.pair"), target: self, action: #selector(pairPressed))
    pair.bezelStyle = .push
    pair.controlSize = .regular
    pair.bezelColor = .controlAccentColor
    if #available(macOS 26.0, *) { pair.tintProminence = .primary }
    pair.translatesAutoresizingMaskIntoConstraints = false
    let close = NSButton(image: NSImage(systemSymbolName: "xmark", accessibilityDescription: T("streaming.home.dismiss")) ?? NSImage(),
                         target: self, action: #selector(dismissPressed))
    close.isBordered = false
    close.contentTintColor = .tertiaryLabelColor
    close.translatesAutoresizingMaskIntoConstraints = false
    for view in [icon, text, pair, close] { addSubview(view) }
    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 44),
      icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14), icon.centerYAnchor.constraint(equalTo: centerYAnchor),
      text.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 10), text.centerYAnchor.constraint(equalTo: centerYAnchor),
      pair.leadingAnchor.constraint(greaterThanOrEqualTo: text.trailingAnchor, constant: 12), pair.centerYAnchor.constraint(equalTo: centerYAnchor),
      close.leadingAnchor.constraint(equalTo: pair.trailingAnchor, constant: 8), close.centerYAnchor.constraint(equalTo: centerYAnchor),
      close.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
      close.widthAnchor.constraint(equalToConstant: 20), close.heightAnchor.constraint(equalToConstant: 20),
    ])
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    needsDisplay = true
  }

  override func updateLayer() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.1).cgColor
    }
  }

  override var wantsUpdateLayer: Bool { true }

  @objc private func pairPressed() { onPair?() }
  @objc private func dismissPressed() { onDismiss?() }
}

/// An app of a remote computer: its icon here, its name, and a dot while it is open.
final class AppTile: NSView {
  var onClick: (() -> Void)?

  init(_ app: HomeApp, iconSize: CGFloat, caption: String? = nil) {
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    let icon = NSImageView(image: NSWorkspace.shared.icon(forFile: app.url.path))
    icon.imageScaling = .scaleProportionallyUpOrDown
    icon.translatesAutoresizingMaskIntoConstraints = false
    let name = HomeStyle.label(app.name, size: 11, color: .secondaryLabelColor)
    name.alignment = .center
    let running = HomeStyle.dot(online: true)
    running.layer?.backgroundColor = NSColor.secondaryLabelColor.cgColor
    running.layer?.cornerRadius = 2
    running.isHidden = !app.running
    var views: [NSView] = [icon, name, running]
    let sub = caption.map { HomeStyle.label($0, size: 10, color: .tertiaryLabelColor) }
    if let sub { sub.alignment = .center; views.append(sub) }
    views.forEach(addSubview)
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: max(80, iconSize + 34)),
      icon.topAnchor.constraint(equalTo: topAnchor), icon.centerXAnchor.constraint(equalTo: centerXAnchor),
      icon.widthAnchor.constraint(equalToConstant: iconSize), icon.heightAnchor.constraint(equalToConstant: iconSize),
      running.widthAnchor.constraint(equalToConstant: 4), running.heightAnchor.constraint(equalToConstant: 4),
      running.topAnchor.constraint(equalTo: icon.bottomAnchor, constant: 2), running.centerXAnchor.constraint(equalTo: centerXAnchor),
      name.topAnchor.constraint(equalTo: icon.bottomAnchor, constant: 8),
      name.leadingAnchor.constraint(equalTo: leadingAnchor), name.trailingAnchor.constraint(equalTo: trailingAnchor),
      (sub ?? name).bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    if let sub {
      NSLayoutConstraint.activate([sub.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 1),
                                   sub.leadingAnchor.constraint(equalTo: leadingAnchor), sub.trailingAnchor.constraint(equalTo: trailingAnchor)])
    }
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel(app.name)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func mouseUp(with event: NSEvent) {
    if bounds.contains(convert(event.locationInWindow, from: nil)) { onClick?() }
  }

  override func accessibilityPerformPress() -> Bool {
    onClick?()
    return true
  }
}
