import AppKit
import StreamLink

/// A computer on stage: its name and what opens it, how it is, its last picture large, and its apps under it.
final class HomeStage: NSView {
  var onOpenDesktop: ((HomeDevice) -> Void)?
  var onHighPerformance: ((HomeDevice) -> Void)?
  var onOpenApp: ((HomeApp) -> Void)?
  /// Pairs with a computer not paired yet, beside Open Desktop.
  var onPair: ((HomeDevice) -> Void)?

  private var computer: HomeComputer?
  private let stack = NSStackView()

  override init(frame: NSRect) {
    super.init(frame: frame)
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 18
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: safeAreaLayoutGuide.topAnchor, constant: 4),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 32),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -32),
      stack.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -24),
    ])
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ computer: HomeComputer) {
    self.computer = computer
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    let device = computer.device

    let header = NSStackView()
    header.orientation = .horizontal
    header.alignment = .bottom
    header.spacing = 16
    let titleColumn = NSStackView()
    titleColumn.orientation = .vertical
    titleColumn.alignment = .leading
    titleColumn.spacing = 8
    let name = HomeStyle.label(device.name, size: 26, weight: .bold)
    name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    titleColumn.addArrangedSubview(name)
    titleColumn.addArrangedSubview(chips(computer))
    titleColumn.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    header.addArrangedSubview(titleColumn)
    header.addArrangedSubview(NSView())
    header.addArrangedSubview(actions(computer))

    let note = HomeStyle.unavailableNote(device)
    let lastFrame = computer.thumbnail.flatMap { NSImage(contentsOf: $0) }
    let stage: NSView
    if let note, lastFrame == nil {
      // Nothing to show of it: a low panel saying why, not a large empty picture.
      stage = emptyPanel(note: note, device: device)
    } else {
      stage = NSView()
      stage.translatesAutoresizingMaskIntoConstraints = false
      let picture = PictureView(cornerRadius: 14)
      picture.image = lastFrame
      picture.placeholder(symbol: HomeStyle.symbol(platform: device.platform, name: device.name), pointSize: 56, offsetY: -12)
      picture.dimmed = note != nil
      picture.layer?.borderWidth = 0.5
      picture.layer?.borderColor = NSColor.separatorColor.cgColor
      stage.addSubview(picture)
      NSLayoutConstraint.activate([
        picture.topAnchor.constraint(equalTo: stage.topAnchor), picture.bottomAnchor.constraint(equalTo: stage.bottomAnchor),
        picture.leadingAnchor.constraint(equalTo: stage.leadingAnchor), picture.trailingAnchor.constraint(equalTo: stage.trailingAnchor),
      ])
      if let note {
        overlay(note: note, device: device, on: stage)
      } else if let age = HomeStyle.frameAge(computer.thumbnail) {
        frameBadge(T("streaming.home.lastFrame", ["time": age]), on: stage)
      }
    }

    for view in [header, stage, appsSection(computer)] as [NSView] { stack.addArrangedSubview(view) }
    NSLayoutConstraint.activate([header.widthAnchor.constraint(equalTo: stack.widthAnchor), stage.widthAnchor.constraint(equalTo: stack.widthAnchor)])
    if note != nil, lastFrame == nil {
      stage.heightAnchor.constraint(equalToConstant: 200).isActive = true
    } else {
      let half = stage.heightAnchor.constraint(equalTo: stage.widthAnchor, multiplier: 0.5)
      half.priority = .defaultHigh
      NSLayoutConstraint.activate([
        half, stage.heightAnchor.constraint(lessThanOrEqualTo: stage.widthAnchor, multiplier: 9.0 / 16.0),
        stage.heightAnchor.constraint(greaterThanOrEqualToConstant: 200),
      ])
    }
  }

  /// Why it cannot be opened, on a faint panel of its own: the symbol and the sentence, nothing boxed inside.
  private func emptyPanel(note: String, device: HomeDevice) -> NSView {
    let panel = ChipView()
    panel.layer?.cornerRadius = 14
    panel.translatesAutoresizingMaskIntoConstraints = false
    let column = noteColumn(note: note, device: device)
    panel.addSubview(column)
    NSLayoutConstraint.activate([
      column.centerXAnchor.constraint(equalTo: panel.centerXAnchor), column.centerYAnchor.constraint(equalTo: panel.centerYAnchor),
      column.widthAnchor.constraint(lessThanOrEqualTo: panel.widthAnchor, constant: -48),
    ])
    return panel
  }

  /// The symbol for why (asleep, or not answering) over the sentence saying it.
  private func noteColumn(note: String, device: HomeDevice) -> NSStackView {
    let icon = NSImageView(image: NSImage(systemSymbolName: device.online ? "exclamationmark.circle" : "moon.zzz", accessibilityDescription: nil)!)
    icon.symbolConfiguration = .init(pointSize: 22, weight: .regular)
    icon.contentTintColor = .tertiaryLabelColor
    let text = HomeStyle.label(note, color: .secondaryLabelColor, lines: 3)
    text.alignment = .center
    text.preferredMaxLayoutWidth = 340
    text.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
    let column = NSStackView(views: [icon, text])
    column.orientation = .vertical
    column.alignment = .centerX
    column.spacing = 10
    column.translatesAutoresizingMaskIntoConstraints = false
    return column
  }

  /// "● Online", where it was reached last ("Local network · 1 ms"), and its kind; one quiet line
  /// ("● Offline · 2 hours ago · Windows") while it cannot be opened.
  private func chips(_ computer: HomeComputer) -> NSView {
    let device = computer.device
    let row = NSStackView()
    row.spacing = 6
    row.alignment = .centerY
    if !device.canStream {
      let line = ([HomeStyle.presence(device)] + [HomeStyle.platformName(device.platform)].compactMap { $0 }).joined(separator: " · ")
      row.addArrangedSubview(HomeStyle.dot(online: device.online))
      row.addArrangedSubview(HomeStyle.label(line, color: .secondaryLabelColor))
      return row
    }
    let presence = NSStackView(views: [HomeStyle.dot(online: device.online),
                                       HomeStyle.label(HomeStyle.presence(device), color: .secondaryLabelColor)])
    presence.spacing = 6
    presence.alignment = .centerY
    row.addArrangedSubview(presence)
    if device.online, let route = HomeStyle.route(computer.lastConnection) {
      let chip = HomeStyle.chip(route, symbol: computer.lastConnection?.route == "lan" ? "wifi" : "globe", strong: true)
      chip.toolTip = HomeStyle.lastTime(computer.lastConnection)
      row.addArrangedSubview(chip)
    }
    if let platform = HomeStyle.platformName(device.platform) {
      row.addArrangedSubview(HomeStyle.chip(platform, symbol: device.platform == "darwin" ? "laptopcomputer" : "desktopcomputer"))
    }
    return row
  }

  private func actions(_ computer: HomeComputer) -> NSView {
    let device = computer.device
    let row = NSStackView()
    row.spacing = 8
    // Nothing to open while it cannot be opened: the stage says why, not greyed-out buttons.
    guard device.canStream else { return row }
    if device.paired == false {
      row.addArrangedSubview(HomeStyle.button(T("streaming.home.pair"), symbol: "key", target: self, action: #selector(pair)))
    }
    if computer.highPerformance {
      let fast = HomeStyle.button(T("streaming.home.highPerformance"), symbol: "bolt", target: self, action: #selector(highPerformance))
      row.addArrangedSubview(fast)
    }
    let open = HomeStyle.button(T("streaming.home.openDesktop"), symbol: "display", primary: true, target: self, action: #selector(openDesktop))
    row.addArrangedSubview(open)
    row.setContentHuggingPriority(.required, for: .horizontal)
    row.setContentCompressionResistancePriority(.required, for: .horizontal)
    return row
  }

  private func frameBadge(_ text: String, on stage: NSView) {
    let icon = NSImageView(image: NSImage(systemSymbolName: "photo", accessibilityDescription: nil)!)
    icon.symbolConfiguration = .init(pointSize: 10, weight: .regular)
    let row = NSStackView(views: [icon, HomeStyle.label(text, size: 11)])
    row.spacing = 5
    row.edgeInsets = NSEdgeInsets(top: 4, left: 10, bottom: 4, right: 10)
    let badge = HomeStyle.glass(row, cornerRadius: 12)
    stage.addSubview(badge)
    NSLayoutConstraint.activate([
      badge.topAnchor.constraint(equalTo: stage.topAnchor, constant: 12), badge.leadingAnchor.constraint(equalTo: stage.leadingAnchor, constant: 12),
    ])
  }

  /// Why it cannot be opened now, on a glass card over its dimmed last picture (the header already
  /// says "Offline · 2 hours ago": the card does not repeat it).
  private func overlay(note: String, device: HomeDevice, on stage: NSView) {
    let column = noteColumn(note: note, device: device)
    column.edgeInsets = NSEdgeInsets(top: 20, left: 28, bottom: 20, right: 28)
    let card = HomeStyle.glass(column, cornerRadius: 18)
    stage.addSubview(card)
    // The glass does not size itself to a wrapping label: the column (340 of text and its insets) does.
    NSLayoutConstraint.activate([
      card.centerXAnchor.constraint(equalTo: stage.centerXAnchor), card.centerYAnchor.constraint(equalTo: stage.centerYAnchor),
      card.widthAnchor.constraint(equalTo: column.widthAnchor), card.heightAnchor.constraint(equalTo: column.heightAnchor),
      column.widthAnchor.constraint(lessThanOrEqualTo: stage.widthAnchor, constant: -48),
    ])
  }

  /// "APPS · Each app opens as its own Mac window" over a row of its apps; greyed out while it cannot be opened.
  private func appsSection(_ computer: HomeComputer) -> NSView {
    let device = computer.device
    if computer.apps.isEmpty {
      return HomeStyle.label(T("streaming.home.noApps", ["name": device.name]), size: 12, color: .tertiaryLabelColor)
    }
    let hint = device.canStream ? T("streaming.home.appsHint") : T("streaming.home.appsOffline")
    let header = NSStackView(views: [HomeStyle.label(T("streaming.home.apps").uppercased(), size: 11, weight: .semibold, color: .tertiaryLabelColor),
                                     HomeStyle.label(hint, size: 11, color: .tertiaryLabelColor)])
    header.spacing = 10
    header.alignment = .firstBaseline
    header.translatesAutoresizingMaskIntoConstraints = false
    let row = NSStackView()
    row.spacing = 4
    row.translatesAutoresizingMaskIntoConstraints = false
    row.alphaValue = device.canStream ? 1 : 0.45
    for app in computer.apps.prefix(10) {
      let tile = AppTile(app, iconSize: 44)
      tile.onClick = { [weak self] in if device.canStream { self?.onOpenApp?(app) } }
      row.addArrangedSubview(tile)
    }
    let section = NSView()
    section.translatesAutoresizingMaskIntoConstraints = false
    section.addSubview(header)
    section.addSubview(row)
    // A tile is wider than its icon (AppTile: max(80, icon + 34)); the first icon lines up with the name above.
    let tileInset = (max(80, 44 + 34) - 44) / 2.0
    NSLayoutConstraint.activate([
      header.topAnchor.constraint(equalTo: section.topAnchor), header.leadingAnchor.constraint(equalTo: section.leadingAnchor),
      header.trailingAnchor.constraint(lessThanOrEqualTo: section.trailingAnchor),
      row.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 10), row.bottomAnchor.constraint(equalTo: section.bottomAnchor),
      row.leadingAnchor.constraint(equalTo: section.leadingAnchor, constant: -tileInset),
      row.trailingAnchor.constraint(lessThanOrEqualTo: section.trailingAnchor),
    ])
    return section
  }

  @objc private func openDesktop() { computer.map { onOpenDesktop?($0.device) } }
  @objc private func highPerformance() { computer.map { onHighPerformance?($0.device) } }

  @objc private func pair() { computer.map { onPair?($0.device) } }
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
