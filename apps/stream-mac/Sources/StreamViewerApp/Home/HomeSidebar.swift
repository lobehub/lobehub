import AppKit
import StreamLink

/// The sidebar: the person's computers as large pictures, the one shown on stage ringed.
final class HomeSidebar: NSViewController {
  var onSelect: ((String) -> Void)?
  var onAddComputer: (() -> Void)?

  private let stack = NSStackView()
  private var tiles: [String: ComputerTile] = [:]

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
    stack.spacing = 6
    stack.edgeInsets = NSEdgeInsets(top: 8, left: 12, bottom: 12, right: 12)
    stack.translatesAutoresizingMaskIntoConstraints = false
    document.addSubview(stack)
    scroll.documentView = document

    let add = NSButton(title: T("streaming.home.addComputer"), image: NSImage(systemSymbolName: "plus", accessibilityDescription: T("streaming.home.addComputer"))!,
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
      // One edge for the whole sidebar: the tiles' pictures (stack 12 + tile 6).
      add.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
      add.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -14),
      document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
      document.trailingAnchor.constraint(equalTo: scroll.contentView.trailingAnchor),
      document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
      stack.leadingAnchor.constraint(equalTo: document.leadingAnchor), stack.trailingAnchor.constraint(equalTo: document.trailingAnchor),
      stack.topAnchor.constraint(equalTo: document.topAnchor), stack.bottomAnchor.constraint(equalTo: document.bottomAnchor),
    ])
    view = root
  }

  func show(_ computers: [HomeComputer], selected: String?) {
    stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    tiles = [:]
    let label = HomeStyle.label(T("streaming.home.computers"), size: 11, weight: .semibold, color: .tertiaryLabelColor)
    let header = NSView()
    header.translatesAutoresizingMaskIntoConstraints = false
    header.addSubview(label)
    NSLayoutConstraint.activate([
      label.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 6), label.trailingAnchor.constraint(lessThanOrEqualTo: header.trailingAnchor),
      label.topAnchor.constraint(equalTo: header.topAnchor), label.bottomAnchor.constraint(equalTo: header.bottomAnchor),
    ])
    stack.addArrangedSubview(header)
    stack.setCustomSpacing(8, after: header)
    for computer in computers {
      let tile = ComputerTile(computer)
      tile.selected = computer.device.id == selected
      tile.onClick = { [weak self] in self?.onSelect?(computer.device.id) }
      stack.addArrangedSubview(tile)
      tile.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -24).isActive = true
      tiles[computer.device.id] = tile
    }
  }

  func select(_ id: String?) {
    for (key, tile) in tiles { tile.selected = key == id }
  }

  @objc private func addComputer() { onAddComputer?() }
}

/// One computer in the sidebar: its picture, a dot and its name, how it is.
final class ComputerTile: NSView {
  var onClick: (() -> Void)?
  var selected = false { didSet { refresh() } }
  private let picture = PictureView(cornerRadius: 8)

  init(_ computer: HomeComputer) {
    super.init(frame: .zero)
    wantsLayer = true
    layer?.cornerRadius = 12
    layer?.cornerCurve = .continuous
    translatesAutoresizingMaskIntoConstraints = false
    picture.image = HomeStyle.picture(computer.thumbnail, platform: computer.device.platform, name: computer.device.name)
    picture.placeholder(symbol: HomeStyle.symbol(platform: computer.device.platform, name: computer.device.name), pointSize: 30)
    picture.dimmed = !computer.device.canStream
    picture.layer?.borderWidth = 0.5
    picture.layer?.borderColor = NSColor.separatorColor.cgColor
    let name = HomeStyle.label(computer.device.name, weight: .semibold)
    let status = HomeStyle.label(HomeStyle.status(computer.device), size: 11, color: .secondaryLabelColor)
    status.lineBreakMode = .byTruncatingTail
    status.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    // How the last session went (route, latency) is there on hover, not printed on every row.
    status.toolTip = HomeStyle.status(computer.device, connection: computer.lastConnection)
    // The dot leads the status line, so the name and the status start on the picture's edge.
    let statusRow = NSStackView(views: [HomeStyle.dot(online: computer.device.online), status])
    statusRow.spacing = 5
    statusRow.alignment = .centerY
    statusRow.translatesAutoresizingMaskIntoConstraints = false
    for view in [picture, name, statusRow] { addSubview(view) }
    NSLayoutConstraint.activate([
      picture.topAnchor.constraint(equalTo: topAnchor, constant: 6),
      picture.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 6),
      picture.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6),
      picture.heightAnchor.constraint(equalTo: picture.widthAnchor, multiplier: 10.0 / 16.0),
      name.topAnchor.constraint(equalTo: picture.bottomAnchor, constant: 8),
      name.leadingAnchor.constraint(equalTo: picture.leadingAnchor),
      name.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -6),
      statusRow.topAnchor.constraint(equalTo: name.bottomAnchor, constant: 2),
      statusRow.leadingAnchor.constraint(equalTo: picture.leadingAnchor),
      statusRow.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -6),
      statusRow.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
    ])
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel("\(computer.device.name), \(HomeStyle.status(computer.device))")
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

  private func refresh() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      // One mark for the selection: the tile's fill.
      layer?.backgroundColor = selected ? NSColor.quaternaryLabelColor.cgColor : NSColor.clear.cgColor
      picture.layer?.borderColor = NSColor.separatorColor.cgColor
    }
  }
}

final class FlippedView: NSView {
  override var isFlipped: Bool { true }
}
