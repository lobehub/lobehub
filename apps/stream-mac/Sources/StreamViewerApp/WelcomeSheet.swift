import AppKit

/// The first time this Mac shows another one (design board "A 第一次连上时的欢迎面板"): a sheet over the
/// viewer with the three things nobody finds alone — popping a window out with ⌥⌘, popped-out apps in
/// the Dock, ⌘Tab and Spotlight, and shortcuts going to the other Mac. Once per Mac, never again.
/// The first PC gets its own, once too — popping its windows out where it streams them one by one
/// (Windows 11), Mac shortcuts sent as a PC's, files dragged in, and Remote Desktop where it offers it.
enum WelcomeSheet {
  enum Kind { case mac, pc }

  struct Row: Equatable {
    let symbol: String
    let color: NSColor
    /// `streaming.welcome.<key>.title` and `.detail`.
    let key: String
  }

  static let shownKey = "lobehub.viewer.welcomed"

  static func key(_ kind: Kind) -> String { kind == .mac ? shownKey : shownKey + ".pc" }

  /// Whether to show it now; it counts as shown from here on.
  static func take(_ kind: Kind = .mac, _ defaults: UserDefaults = .standard) -> Bool {
    guard !defaults.bool(forKey: key(kind)) else { return false }
    defaults.set(true, forKey: key(kind))
    return true
  }

  static func take(_ defaults: UserDefaults) -> Bool { take(.mac, defaults) }

  static func rows(_ kind: Kind, rdp: Bool, windows: Bool = false) -> [Row] {
    switch kind {
    case .mac:
      return [Row(symbol: "macwindow.on.rectangle", color: .systemBlue, key: "popOut"),
              Row(symbol: "dock.rectangle", color: .systemGreen, key: "apps"),
              Row(symbol: "command", color: .systemOrange, key: "keys")]
    case .pc:
      return (windows ? [Row(symbol: "macwindow.on.rectangle", color: .systemGreen, key: "pcPopOut")] : [])
        + [Row(symbol: "command", color: .systemOrange, key: "pcKeys"),
              Row(symbol: "arrow.down.doc", color: .systemBlue, key: "pcFiles")]
        + (rdp ? [Row(symbol: "bolt.fill", color: .systemPurple, key: "pcRdp")] : [])
    }
  }

  @MainActor
  static func show(over window: NSWindow, name: String, kind: Kind = .mac, rdp: Bool = false, windows: Bool = false) {
    let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 540, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
    let icon = NSImageView(image: NSApp.applicationIconImage)
    icon.imageScaling = .scaleProportionallyUpOrDown
    let title = NSTextField(wrappingLabelWithString: T("streaming.welcome.title", ["name": name]))
    title.font = .systemFont(ofSize: 20, weight: .bold)
    let subtitle = NSTextField(wrappingLabelWithString: T(kind == .pc ? "streaming.welcome.pcSubtitle" : "streaming.welcome.subtitle"))
    subtitle.textColor = .secondaryLabelColor
    let head = NSStackView(views: [title, subtitle])
    head.orientation = .vertical
    head.alignment = .leading
    head.spacing = 4
    let top = NSStackView(views: [icon, head])
    top.spacing = 16
    top.alignment = .centerY
    var rows: [NSView] = [top]
    let values = ["name": name]
    for item in Self.rows(kind, rdp: rdp, windows: windows) {
      rows.append(separator())
      rows.append(row(symbol: item.symbol, color: item.color, title: T("streaming.welcome.\(item.key).title", values),
                      detail: T("streaming.welcome.\(item.key).detail", values)))
    }
    let start = NSButton(title: T("streaming.welcome.start"), target: nil, action: nil)
    start.keyEquivalent = "\r"
    start.controlSize = .large
    let footer = NSStackView(views: [NSView(), start])
    rows.append(footer)
    let stack = NSStackView(views: rows)
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 12
    stack.edgeInsets = NSEdgeInsets(top: 28, left: 32, bottom: 24, right: 32)
    stack.translatesAutoresizingMaskIntoConstraints = false
    let content = NSView()
    content.addSubview(stack)
    sheet.contentView = content
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: content.leadingAnchor), stack.trailingAnchor.constraint(equalTo: content.trailingAnchor),
      stack.topAnchor.constraint(equalTo: content.topAnchor), stack.bottomAnchor.constraint(equalTo: content.bottomAnchor),
      content.widthAnchor.constraint(equalToConstant: 540),
      icon.widthAnchor.constraint(equalToConstant: 64), icon.heightAnchor.constraint(equalToConstant: 64),
      footer.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -64),
    ])
    for view in rows where view !== top && view !== footer {
      view.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -64).isActive = true
    }
    let closer = SheetCloser(sheet: sheet, parent: window)
    start.target = closer
    start.action = #selector(SheetCloser.close)
    objc_setAssociatedObject(sheet, &SheetCloser.key, closer, .OBJC_ASSOCIATION_RETAIN)
    window.beginSheet(sheet)
  }

  @MainActor
  private static func row(symbol: String, color: NSColor, title: String, detail: String) -> NSView {
    let tile = NSView()
    tile.wantsLayer = true
    tile.layer?.cornerRadius = 9
    tile.layer?.backgroundColor = color.cgColor
    let glyph = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 17, weight: .medium)) ?? NSImage())
    glyph.contentTintColor = .white
    glyph.translatesAutoresizingMaskIntoConstraints = false
    tile.addSubview(glyph)
    let heading = NSTextField(labelWithString: title)
    heading.font = .systemFont(ofSize: 13, weight: .semibold)
    let body = NSTextField(wrappingLabelWithString: detail)
    body.textColor = .secondaryLabelColor
    let text = NSStackView(views: [heading, body])
    text.orientation = .vertical
    text.alignment = .leading
    text.spacing = 3
    let row = NSStackView(views: [tile, text])
    row.alignment = .top
    row.spacing = 14
    NSLayoutConstraint.activate([
      tile.widthAnchor.constraint(equalToConstant: 36), tile.heightAnchor.constraint(equalToConstant: 36),
      glyph.centerXAnchor.constraint(equalTo: tile.centerXAnchor), glyph.centerYAnchor.constraint(equalTo: tile.centerYAnchor),
    ])
    return row
  }

  @MainActor
  private static func separator() -> NSView {
    let line = NSBox()
    line.boxType = .separator
    return line
  }
}

/// Ends the sheet from its button.
private final class SheetCloser: NSObject {
  nonisolated(unsafe) static var key = 0
  weak var sheet: NSWindow?
  weak var parent: NSWindow?
  init(sheet: NSWindow, parent: NSWindow) { self.sheet = sheet; self.parent = parent }
  @MainActor @objc func close() {
    guard let sheet else { return }
    parent?.endSheet(sheet)
  }
}

