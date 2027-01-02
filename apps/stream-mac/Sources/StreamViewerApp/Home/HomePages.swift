import AppKit
import StreamLink

/// A scrolling column the Library pages (Recent, All Apps) fill.
class HomeScrollPage: NSView {
  let stack = NSStackView()

  override init(frame: NSRect) {
    super.init(frame: frame)
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.automaticallyAdjustsContentInsets = true
    scroll.translatesAutoresizingMaskIntoConstraints = false
    let document = FlippedView()
    document.translatesAutoresizingMaskIntoConstraints = false
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 12
    stack.edgeInsets = NSEdgeInsets(top: 12, left: 32, bottom: 28, right: 32)
    stack.translatesAutoresizingMaskIntoConstraints = false
    document.addSubview(stack)
    scroll.documentView = document
    addSubview(scroll)
    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: topAnchor), scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
      scroll.leadingAnchor.constraint(equalTo: leadingAnchor), scroll.trailingAnchor.constraint(equalTo: trailingAnchor),
      document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
      document.trailingAnchor.constraint(equalTo: scroll.contentView.trailingAnchor),
      document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
      stack.leadingAnchor.constraint(equalTo: document.leadingAnchor), stack.trailingAnchor.constraint(equalTo: document.trailingAnchor),
      stack.topAnchor.constraint(equalTo: document.topAnchor), stack.bottomAnchor.constraint(equalTo: document.bottomAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError() }

  func clear() { stack.arrangedSubviews.forEach { $0.removeFromSuperview() } }

  /// The page's large title ("Recent", "All Apps").
  func title(_ text: String) {
    let title = HomeStyle.label(text, size: 22, weight: .bold)
    stack.addArrangedSubview(title)
    stack.setCustomSpacing(14, after: title)
  }

  func fullWidth(_ view: NSView) {
    stack.addArrangedSubview(view)
    view.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -64).isActive = true
  }
}

/// The Apps tab: each computer's apps under its name; an offline computer's greyed out.
final class HomeAppsPage: HomeScrollPage {
  var onOpenApp: ((HomeApp) -> Void)?
  var onOpenDesktop: ((HomeDevice) -> Void)?

  func show(_ computers: [HomeComputer]) {
    clear()
    title(T("streaming.home.allApps"))
    if computers.allSatisfy({ $0.apps.isEmpty }) {
      stack.addArrangedSubview(HomeStyle.label(T("streaming.home.noAppsYet"), color: .secondaryLabelColor, lines: 2))
      return
    }
    for computer in computers {
      let device = computer.device
      let note = device.canStream ? HomeStyle.platformName(device.platform)
        : device.online ? HomeStyle.unavailableNote(device) : T("streaming.home.appsOffline")
      let header = NSStackView(views: [HomeStyle.dot(online: device.online), HomeStyle.label(device.name, weight: .semibold),
                                       HomeStyle.label(note ?? "", size: 12, color: .secondaryLabelColor)])
      header.spacing = 8
      header.alignment = .centerY
      stack.addArrangedSubview(header)
      let grid = NSStackView()
      grid.spacing = 6
      grid.alphaValue = device.canStream ? 1 : 0.45
      let desktop = DesktopTile(computer)
      desktop.onClick = { [weak self] in if device.canStream { self?.onOpenDesktop?(device) } }
      grid.addArrangedSubview(desktop)
      for app in computer.apps {
        let tile = AppTile(app, iconSize: 60)
        tile.onClick = { [weak self] in if device.canStream { self?.onOpenApp?(app) } }
        grid.addArrangedSubview(tile)
      }
      stack.addArrangedSubview(grid)
      stack.setCustomSpacing(26, after: grid)
    }
  }
}

/// A computer's desktop among its apps: its last picture as the icon.
final class DesktopTile: NSView {
  var onClick: (() -> Void)?

  init(_ computer: HomeComputer) {
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    let picture = PictureView(cornerRadius: 14)
    picture.image = HomeStyle.picture(computer.thumbnail, platform: computer.device.platform)
    picture.placeholder(symbol: HomeStyle.symbol(platform: computer.device.platform, name: computer.device.name), pointSize: 24)
    let name = HomeStyle.label(T("streaming.home.desktop"), size: 11, color: .secondaryLabelColor)
    name.alignment = .center
    addSubview(picture)
    addSubview(name)
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 94),
      picture.topAnchor.constraint(equalTo: topAnchor), picture.centerXAnchor.constraint(equalTo: centerXAnchor),
      picture.widthAnchor.constraint(equalToConstant: 60), picture.heightAnchor.constraint(equalToConstant: 60),
      name.topAnchor.constraint(equalTo: picture.bottomAnchor, constant: 8), name.bottomAnchor.constraint(equalTo: bottomAnchor),
      name.leadingAnchor.constraint(equalTo: leadingAnchor), name.trailingAnchor.constraint(equalTo: trailingAnchor),
    ])
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel("\(computer.device.name) \(T("streaming.home.desktop"))")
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

/// The Recent tab: what was opened, by day; a row's Open opens it again.
final class HomeRecentPage: HomeScrollPage {
  var onOpen: ((RecentEntry) -> Void)?
  /// The picture a row shows: a computer's last frame, an app's icon.
  var picture: ((RecentEntry) -> NSImage?)?

  func show(_ sections: [RecentSection]) {
    clear()
    title(T("streaming.home.recent"))
    if sections.isEmpty {
      stack.addArrangedSubview(HomeStyle.label(T("streaming.home.recentEmpty"), color: .secondaryLabelColor))
      return
    }
    for section in sections {
      let title = switch section.day {
      case .today: T("streaming.home.today")
      case .yesterday: T("streaming.home.yesterday")
      case .earlier: T("streaming.home.earlier")
      }
      let header = HomeStyle.label(title.uppercased(), size: 11, weight: .semibold, color: .tertiaryLabelColor)
      stack.addArrangedSubview(header)
      for row in section.rows {
        let view = RecentRowView(row, picture: picture?(row.entry))
        view.onOpen = { [weak self] in self?.onOpen?(row.entry) }
        fullWidth(view)
      }
    }
  }
}

final class RecentRowView: NSView {
  var onOpen: (() -> Void)?
  private let open: NSButton

  init(_ row: RecentRow, picture: NSImage?) {
    let entry = row.entry
    open = HomeStyle.button(T("streaming.home.open"), symbol: nil, target: nil, action: nil)
    super.init(frame: .zero)
    wantsLayer = true
    layer?.cornerRadius = 12
    layer?.cornerCurve = .continuous
    translatesAutoresizingMaskIntoConstraints = false
    let thumb = PictureView(cornerRadius: 8)
    thumb.image = picture
    thumb.placeholder(symbol: "desktopcomputer", pointSize: 18)
    if entry.bundleId != nil { thumb.layer?.contentsGravity = .resizeAspect; thumb.fill = false }
    let title = HomeStyle.label(entry.appName ?? T("streaming.home.recentDesktop", ["name": entry.name]), weight: .semibold)
    var parts = [entry.name, HomeStyle.relative(entry.at)]
    if entry.highPerformance { parts.append(T("streaming.home.highPerformance")) }
    let sub = HomeStyle.label(parts.joined(separator: " · "), size: 12, color: .secondaryLabelColor)
    open.target = self
    open.action = #selector(openPressed)
    open.isEnabled = row.online
    open.alphaValue = 0
    for view in [thumb, title, sub, open] as [NSView] { addSubview(view) }
    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 79),
      thumb.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8), thumb.centerYAnchor.constraint(equalTo: centerYAnchor),
      thumb.widthAnchor.constraint(equalToConstant: 112), thumb.heightAnchor.constraint(equalToConstant: 63),
      title.leadingAnchor.constraint(equalTo: thumb.trailingAnchor, constant: 14),
      title.bottomAnchor.constraint(equalTo: centerYAnchor, constant: -1),
      title.trailingAnchor.constraint(lessThanOrEqualTo: open.leadingAnchor, constant: -12),
      sub.leadingAnchor.constraint(equalTo: title.leadingAnchor), sub.topAnchor.constraint(equalTo: centerYAnchor, constant: 3),
      sub.trailingAnchor.constraint(lessThanOrEqualTo: open.leadingAnchor, constant: -12),
      open.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14), open.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect], owner: self))
    alphaValue = row.online ? 1 : 0.6
  }

  required init?(coder: NSCoder) { fatalError() }

  override func mouseEntered(with event: NSEvent) { hover(true) }
  override func mouseExited(with event: NSEvent) { hover(false) }

  override func mouseUp(with event: NSEvent) {
    if event.clickCount == 2, open.isEnabled { onOpen?() }
  }

  private func hover(_ on: Bool) {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = on ? NSColor.quaternaryLabelColor.withAlphaComponent(0.5).cgColor : NSColor.clear.cgColor
    }
    open.animator().alphaValue = on ? 1 : 0
  }

  @objc private func openPressed() { onOpen?() }
}

/// Signed out, no other computers, or the list still on its way.
final class HomeEmptyPage: NSView {
  var onAction: (() -> Void)?

  init(symbol: String, title: String, note: String, action: String?) {
    super.init(frame: .zero)
    let badge = NSView()
    badge.wantsLayer = true
    badge.layer?.cornerRadius = 18
    badge.layer?.cornerCurve = .continuous
    badge.layer?.backgroundColor = NSColor.quaternaryLabelColor.cgColor
    let icon = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil)!)
    icon.symbolConfiguration = .init(pointSize: 30, weight: .regular)
    icon.contentTintColor = .secondaryLabelColor
    icon.translatesAutoresizingMaskIntoConstraints = false
    badge.addSubview(icon)
    let column = NSStackView(views: [badge, HomeStyle.label(title, size: 17, weight: .semibold)])
    column.orientation = .vertical
    column.alignment = .centerX
    column.spacing = 14
    let text = HomeStyle.label(note, color: .secondaryLabelColor, lines: 3)
    text.alignment = .center
    column.addArrangedSubview(text)
    if let action {
      let button = HomeStyle.button(action, symbol: nil, primary: true, target: self, action: #selector(act))
      column.addArrangedSubview(button)
      column.setCustomSpacing(18, after: text)
    }
    column.translatesAutoresizingMaskIntoConstraints = false
    addSubview(column)
    NSLayoutConstraint.activate([
      badge.widthAnchor.constraint(equalToConstant: 72), badge.heightAnchor.constraint(equalToConstant: 72),
      icon.centerXAnchor.constraint(equalTo: badge.centerXAnchor), icon.centerYAnchor.constraint(equalTo: badge.centerYAnchor),
      text.widthAnchor.constraint(lessThanOrEqualToConstant: 380),
      column.centerXAnchor.constraint(equalTo: centerXAnchor), column.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError() }

  @objc private func act() { onAction?() }
}
