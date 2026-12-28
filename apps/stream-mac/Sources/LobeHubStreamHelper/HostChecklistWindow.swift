import AppKit
import StreamHelper
import StreamLink

/// The permissions window (design board "host checklist"): what streaming needs on this Mac, each
/// with its state read live from a new process, and "Allow…" for what is missing, which has LobeHub
/// guide the person there. Nothing needs a restart: a row turns to Allowed as soon as it is.
@MainActor
final class HostChecklistWindow: NSObject, NSWindowDelegate {
  /// Guides to `permission` (screen, accessibility, inputMonitoring, localNetwork).
  var allow: ((String) -> Void)?
  /// macOS refused a send on the local network since the helper started.
  var localNetworkDenied = false

  private let strings: ViewerStrings
  private nonisolated let check: @Sendable () -> HostPermissions?
  private var window: NSWindow?
  private var timer: Timer?
  private var rowsStack = NSStackView()
  private var shown: [HostChecklist.Row] = []
  private var checking = false

  init(strings: ViewerStrings = .shared, check: @escaping @Sendable () -> HostPermissions?) {
    self.strings = strings
    self.check = check
  }

  private func t(_ key: String) -> String { strings.t("streaming.hostPermissions.\(key)") }

  /// Call on the main thread.
  func show(locale: String?) {
    if let locale { strings.use(locale: locale) }
    if window == nil { window = make() }
    refresh()
    timer?.invalidate()
    timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.refresh() }
    }
    NSApp.activate()
    window?.center()
    window?.makeKeyAndOrderFront(nil)
  }

  nonisolated func windowWillClose(_ notification: Notification) {
    MainActor.assumeIsolated { stopped() }
  }

  private func stopped() {
    timer?.invalidate()
    timer = nil
    window = nil
  }

  @objc private func close(_ sender: Any?) { window?.close() }

  @objc private func allowPressed(_ sender: NSButton) {
    guard let permission = sender.identifier?.rawValue else { return }
    allow?(permission)
  }

  private func refresh() {
    guard !checking else { return }
    checking = true
    let check = self.check
    DispatchQueue.global(qos: .userInitiated).async {
      let permissions = check()
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.checking = false
        guard let permissions else { return }
        let rows = HostChecklist.rows(permissions, localNetworkDenied: self.localNetworkDenied)
        if rows != self.shown { self.show(rows) }
      }
    }
  }

  // MARK: - Layout

  private static let tiles: [String: (symbol: String, color: NSColor)] = [
    "screen": ("rectangle.dashed.badge.record", .systemIndigo),
    "accessibility": ("accessibility", .systemBlue),
    "inputMonitoring": ("keyboard", .systemGray),
    "localNetwork": ("network", .systemGreen),
  ]

  private func make() -> NSWindow {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 440), styleMask: [.titled, .closable],
                          backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.delegate = self
    window.level = .floating

    let icon = NSImageView(image: Self.lobeHubIcon())
    icon.translatesAutoresizingMaskIntoConstraints = false
    let title = NSTextField(labelWithString: t("title"))
    title.font = .systemFont(ofSize: 19, weight: .bold)
    let subtitle = NSTextField(wrappingLabelWithString: t("subtitle"))
    subtitle.textColor = .secondaryLabelColor
    subtitle.preferredMaxLayoutWidth = 440
    let heading = NSStackView(views: [title, subtitle])
    heading.orientation = .vertical
    heading.alignment = .leading
    heading.spacing = 4
    let header = NSStackView(views: [icon, heading])
    header.alignment = .centerY
    header.spacing = 16

    rowsStack.orientation = .vertical
    rowsStack.spacing = 0
    rowsStack.setHuggingPriority(.required, for: .vertical)
    rowsStack.alignment = .leading
    let group = NSView()
    group.wantsLayer = true
    group.layer?.cornerRadius = 12
    group.layer?.backgroundColor = NSColor.quaternarySystemFill.cgColor
    rowsStack.translatesAutoresizingMaskIntoConstraints = false
    group.addSubview(rowsStack)

    let later = NSButton(title: t("later"), target: self, action: #selector(close(_:)))
    later.keyEquivalent = "\u{1b}"
    let done = NSButton(title: t("done"), target: self, action: #selector(close(_:)))
    done.keyEquivalent = "\r"
    let buttons = NSStackView(views: [later, done])
    buttons.spacing = 10

    let content = NSView()
    for view in [header, group, buttons] as [NSView] {
      view.translatesAutoresizingMaskIntoConstraints = false
      content.addSubview(view)
    }
    NSLayoutConstraint.activate([
      icon.widthAnchor.constraint(equalToConstant: 56),
      icon.heightAnchor.constraint(equalToConstant: 56),
      header.topAnchor.constraint(equalTo: content.topAnchor, constant: 44),
      header.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 32),
      header.trailingAnchor.constraint(lessThanOrEqualTo: content.trailingAnchor, constant: -32),
      group.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 22),
      group.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 32),
      group.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -32),
      rowsStack.topAnchor.constraint(equalTo: group.topAnchor),
      rowsStack.bottomAnchor.constraint(equalTo: group.bottomAnchor),
      rowsStack.leadingAnchor.constraint(equalTo: group.leadingAnchor, constant: 14),
      rowsStack.trailingAnchor.constraint(equalTo: group.trailingAnchor, constant: -14),
      buttons.topAnchor.constraint(equalTo: group.bottomAnchor, constant: 24),
      buttons.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -24),
      buttons.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -22),
    ])
    window.contentView = content
    return window
  }

  private func show(_ rows: [HostChecklist.Row]) {
    shown = rows
    rowsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
    for (index, row) in rows.enumerated() {
      if index > 0 {
        let line = NSBox()
        line.boxType = .separator
        rowsStack.addArrangedSubview(line)
        line.widthAnchor.constraint(equalTo: rowsStack.widthAnchor).isActive = true
      }
      let view = make(row)
      rowsStack.addArrangedSubview(view)
      view.widthAnchor.constraint(equalTo: rowsStack.widthAnchor).isActive = true
    }
    // As tall as what it shows: the window keeps its top where it is.
    guard let window, let content = window.contentView else { return }
    content.layoutSubtreeIfNeeded()
    let size = NSSize(width: window.contentLayoutRect.width, height: content.fittingSize.height)
    var frame = window.frameRect(forContentRect: NSRect(origin: .zero, size: size))
    frame.origin = NSPoint(x: window.frame.minX, y: window.frame.maxY - frame.height)
    window.setFrame(frame, display: true)
  }

  private func make(_ row: HostChecklist.Row) -> NSView {
    let tile = Self.tiles[row.permission] ?? ("questionmark", .systemGray)
    let badge = NSView()
    badge.wantsLayer = true
    badge.layer?.cornerRadius = 8
    badge.layer?.backgroundColor = tile.color.cgColor
    let symbol = NSImageView(image: NSImage(systemSymbolName: tile.symbol, accessibilityDescription: nil) ?? NSImage())
    symbol.symbolConfiguration = .init(pointSize: 15, weight: .medium)
    symbol.contentTintColor = .white
    symbol.translatesAutoresizingMaskIntoConstraints = false
    badge.addSubview(symbol)
    badge.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      badge.widthAnchor.constraint(equalToConstant: 30), badge.heightAnchor.constraint(equalToConstant: 30),
      symbol.centerXAnchor.constraint(equalTo: badge.centerXAnchor), symbol.centerYAnchor.constraint(equalTo: badge.centerYAnchor),
    ])

    let name = NSTextField(labelWithString: t("\(row.permission).title"))
    name.font = .systemFont(ofSize: 13, weight: .medium)
    let detail = NSTextField(labelWithString: t("\(row.permission).detail"))
    detail.font = .systemFont(ofSize: 11)
    detail.textColor = .secondaryLabelColor
    let text = NSStackView(views: [name, detail])
    text.orientation = .vertical
    text.alignment = .leading
    text.spacing = 2
    text.setContentHuggingPriority(.defaultLow, for: .horizontal)

    let trailing: NSView
    switch row.state {
    case .allowed:
      trailing = status("checkmark.circle.fill", t("allowed"), .systemGreen)
    case .unknown:
      trailing = status(nil, t("noProblem"), .secondaryLabelColor)
    case .missing:
      let button = NSButton(title: t("allow"), target: self, action: #selector(allowPressed(_:)))
      button.identifier = NSUserInterfaceItemIdentifier(row.permission)
      button.bezelStyle = .push
      trailing = button
    }
    let line = NSStackView(views: [badge, text, NSView(), trailing])
    line.alignment = .centerY
    line.spacing = 12
    line.edgeInsets = NSEdgeInsets(top: 11, left: 0, bottom: 11, right: 0)
    return line
  }

  private func status(_ symbol: String?, _ text: String, _ color: NSColor) -> NSView {
    let label = NSTextField(labelWithString: text)
    label.textColor = color
    label.font = .systemFont(ofSize: 13, weight: symbol == nil ? .regular : .medium)
    guard let symbol, let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil) else { return label }
    let mark = NSImageView(image: image)
    mark.contentTintColor = color
    let stack = NSStackView(views: [mark, label])
    stack.spacing = 5
    return stack
  }

  /// LobeHub's own icon: this helper sits in LobeHub.app/Contents/Helpers.
  private static func lobeHubIcon() -> NSImage {
    let outer = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    guard outer.pathExtension == "app" else { return NSApp.applicationIconImage }
    return NSWorkspace.shared.icon(forFile: outer.path)
  }
}
