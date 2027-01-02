import AppKit
import StreamLink

/// What the home window shows on the right: a computer on stage, or one of the Library pages.
enum HomeSection: Equatable {
  case computer
  case recent
  case apps
}

/// The sidebar: the person's computers as compact rows, then the Library (Recent, All Apps), then Add Computer.
final class HomeSidebar: NSViewController {
  var onSelect: ((String) -> Void)?
  var onLibrary: ((HomeSection) -> Void)?
  var onAddComputer: (() -> Void)?

  private let stack = NSStackView()
  private var rows: [String: ComputerRow] = [:]
  private var recentRow: LibraryRow?
  private var appsRow: LibraryRow?

  override func loadView() {
    let root = NSView()
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.translatesAutoresizingMaskIntoConstraints = false
    let document = FlippedView()
    document.translatesAutoresizingMaskIntoConstraints = false
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 2
    stack.edgeInsets = NSEdgeInsets(top: 8, left: 10, bottom: 12, right: 10)
    stack.translatesAutoresizingMaskIntoConstraints = false
    document.addSubview(stack)
    scroll.documentView = document

    let add = NSButton(title: T("streaming.home.addComputer"),
                       image: NSImage(systemSymbolName: "plus.circle", accessibilityDescription: T("streaming.home.addComputer"))!,
                       target: self, action: #selector(addComputer))
    add.isBordered = false
    add.imagePosition = .imageLeading
    add.contentTintColor = .secondaryLabelColor
    add.translatesAutoresizingMaskIntoConstraints = false
    root.addSubview(scroll)
    root.addSubview(add)
    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: root.safeAreaLayoutGuide.topAnchor),
      scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      scroll.bottomAnchor.constraint(equalTo: add.topAnchor, constant: -8),
      add.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 20),
      add.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -14),
      document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
      document.trailingAnchor.constraint(equalTo: scroll.contentView.trailingAnchor),
      document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
      stack.leadingAnchor.constraint(equalTo: document.leadingAnchor), stack.trailingAnchor.constraint(equalTo: document.trailingAnchor),
      stack.topAnchor.constraint(equalTo: document.topAnchor), stack.bottomAnchor.constraint(equalTo: document.bottomAnchor),
    ])
    view = root
  }

  func show(_ computers: [HomeComputer], recents: Int, apps: Int, section: HomeSection, selected: String?) {
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    rows = [:]
    addHeader(T("streaming.home.computers"), first: true)
    for computer in computers {
      let row = ComputerRow(computer)
      row.onClick = { [weak self] in self?.onSelect?(computer.device.id) }
      fullWidth(row)
      rows[computer.device.id] = row
    }
    addHeader(T("streaming.home.library"), first: false)
    let recent = LibraryRow(symbol: "clock", title: T("streaming.home.recent"), count: recents)
    recent.onClick = { [weak self] in self?.onLibrary?(.recent) }
    let all = LibraryRow(symbol: "square.grid.2x2", title: T("streaming.home.allApps"), count: apps)
    all.onClick = { [weak self] in self?.onLibrary?(.apps) }
    fullWidth(recent)
    fullWidth(all)
    recentRow = recent
    appsRow = all
    select(section, computer: selected)
  }

  func select(_ section: HomeSection, computer: String?) {
    for (key, row) in rows { row.selected = section == .computer && key == computer }
    recentRow?.selected = section == .recent
    appsRow?.selected = section == .apps
  }

  private func addHeader(_ title: String, first: Bool) {
    let header = HomeStyle.label(title, size: 11, weight: .semibold, color: .tertiaryLabelColor)
    let box = NSView()
    box.translatesAutoresizingMaskIntoConstraints = false
    box.addSubview(header)
    NSLayoutConstraint.activate([
      header.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 10),
      header.topAnchor.constraint(equalTo: box.topAnchor, constant: first ? 4 : 16),
      header.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -6),
    ])
    fullWidth(box)
  }

  private func fullWidth(_ view: NSView) {
    stack.addArrangedSubview(view)
    view.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -20).isActive = true
  }

  @objc private func addComputer() { onAddComputer?() }
}

/// A sidebar row that highlights when it is the one shown on the right.
class SidebarRow: NSView {
  var onClick: (() -> Void)?
  var selected = false { didSet { refresh() } }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.cornerRadius = 8
    layer?.cornerCurve = .continuous
    translatesAutoresizingMaskIntoConstraints = false
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func mouseUp(with event: NSEvent) {
    if bounds.contains(convert(event.locationInWindow, from: nil)) { onClick?() }
  }

  override func accessibilityPerformPress() -> Bool {
    onClick?()
    return true
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    refresh()
  }

  func refresh() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = selected ? NSColor.quaternaryLabelColor.cgColor : NSColor.clear.cgColor
    }
  }
}

/// One computer in the sidebar: a small picture, its name, and how it is ("Local network · 1 ms", "Offline · 51 min ago").
final class ComputerRow: SidebarRow {
  init(_ computer: HomeComputer) {
    super.init(frame: .zero)
    let device = computer.device
    let picture = PictureView(cornerRadius: 5)
    picture.image = HomeStyle.picture(computer.thumbnail, platform: device.platform, name: device.name)
    picture.placeholder(symbol: HomeStyle.symbol(platform: device.platform, name: device.name), pointSize: 14)
    picture.dimmed = !device.canStream
    picture.layer?.borderWidth = 0.5
    picture.layer?.borderColor = NSColor.separatorColor.cgColor
    let name = HomeStyle.label(device.name, weight: .semibold)
    name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    let dot = HomeStyle.dot(online: device.online)
    let status = HomeStyle.label(HomeStyle.brief(device, connection: computer.lastConnection), size: 11, color: .secondaryLabelColor)
    status.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    status.toolTip = HomeStyle.status(device, connection: computer.lastConnection)
    for view in [picture, name, dot, status] { addSubview(view) }
    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 48),
      picture.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6), picture.centerYAnchor.constraint(equalTo: centerYAnchor),
      picture.widthAnchor.constraint(equalToConstant: 56), picture.heightAnchor.constraint(equalToConstant: 35),
      name.leadingAnchor.constraint(equalTo: picture.trailingAnchor, constant: 10),
      name.bottomAnchor.constraint(equalTo: centerYAnchor, constant: 0),
      name.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -8),
      dot.leadingAnchor.constraint(equalTo: name.leadingAnchor), dot.centerYAnchor.constraint(equalTo: status.centerYAnchor),
      status.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 5),
      status.topAnchor.constraint(equalTo: centerYAnchor, constant: 1),
      status.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -8),
    ])
    setAccessibilityLabel("\(device.name), \(HomeStyle.status(device))")
  }

  required init?(coder: NSCoder) { fatalError() }
}

/// Recent or All Apps in the sidebar's Library: an accent symbol, the name, and how many.
final class LibraryRow: SidebarRow {
  init(symbol: String, title: String, count: Int) {
    super.init(frame: .zero)
    let icon = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil)!)
    icon.symbolConfiguration = .init(pointSize: 14, weight: .regular)
    icon.contentTintColor = .controlAccentColor
    icon.translatesAutoresizingMaskIntoConstraints = false
    let name = HomeStyle.label(title)
    let number = HomeStyle.label(String(count), size: 12, color: .tertiaryLabelColor)
    number.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
    for view in [icon, name, number] { addSubview(view) }
    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 30),
      icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10), icon.centerYAnchor.constraint(equalTo: centerYAnchor),
      icon.widthAnchor.constraint(equalToConstant: 18),
      name.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 8), name.centerYAnchor.constraint(equalTo: centerYAnchor),
      name.trailingAnchor.constraint(lessThanOrEqualTo: number.leadingAnchor, constant: -8),
      number.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10), number.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    setAccessibilityLabel("\(title), \(count)")
  }

  required init?(coder: NSCoder) { fatalError() }
}

final class FlippedView: NSView {
  override var isFlipped: Bool { true }
}
