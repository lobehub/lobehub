import AppKit
import StreamLink

/// The Computers tab: the selected computer on stage, its picture large, what opens it, and its apps.
final class HomeStage: NSView {
  var onOpenDesktop: ((HomeDevice) -> Void)?
  var onHighPerformance: ((HomeDevice) -> Void)?
  var onOpenApp: ((HomeApp) -> Void)?
  var onShowAppsFolder: (() -> Void)?

  private var computer: HomeComputer?
  private let stack = NSStackView()

  override init(frame: NSRect) {
    super.init(frame: frame)
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 18
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: safeAreaLayoutGuide.topAnchor, constant: 18),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 44),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -44),
      stack.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -20),
    ])
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ computer: HomeComputer) {
    self.computer = computer
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    let device = computer.device
    let width = stack.widthAnchor

    let header = NSStackView()
    header.orientation = .horizontal
    header.alignment = .lastBaseline
    header.spacing = 10
    let name = HomeStyle.label(device.name, size: 26, weight: .bold)
    name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    let line = [HomeStyle.status(device, connection: computer.lastConnection), HomeStyle.platformName(device.platform)]
      .compactMap { $0 }.joined(separator: " · ")
    let status = HomeStyle.label(line, color: .secondaryLabelColor)
    let dot = HomeStyle.dot(online: device.online)
    let statusRow = NSStackView(views: [dot, status])
    statusRow.spacing = 6
    statusRow.alignment = .centerY
    header.addArrangedSubview(name)
    header.addArrangedSubview(statusRow)
    header.addArrangedSubview(NSView())

    let picture = PictureView(cornerRadius: 12)
    picture.image = HomeStyle.picture(computer.thumbnail, platform: device.platform)
    picture.dimmed = !device.canStream
    picture.layer?.borderWidth = 0.5
    picture.layer?.borderColor = NSColor.separatorColor.cgColor

    let actions = NSStackView()
    actions.spacing = 10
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

    for view in [header, picture, actions] as [NSView] { stack.addArrangedSubview(view) }
    header.widthAnchor.constraint(equalTo: picture.widthAnchor).isActive = true
    let fill = picture.widthAnchor.constraint(equalTo: width)
    fill.priority = .defaultHigh
    NSLayoutConstraint.activate([
      fill, picture.widthAnchor.constraint(lessThanOrEqualToConstant: 760),
      picture.heightAnchor.constraint(equalTo: picture.widthAnchor, multiplier: 9.0 / 16.0),
    ])
    stack.setCustomSpacing(14, after: header)

    if let note = HomeStyle.unavailableNote(device) {
      stack.addArrangedSubview(HomeStyle.label(note, color: .secondaryLabelColor))
    } else {
      if computer.apps.isEmpty {
        stack.addArrangedSubview(HomeStyle.label(T("streaming.home.noApps", ["name": device.name]), size: 12, color: .tertiaryLabelColor))
      } else {
        stack.addArrangedSubview(dock(computer.apps))
        stack.addArrangedSubview(HomeStyle.label(T("streaming.home.appsHint"), size: 11, color: .tertiaryLabelColor))
      }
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
