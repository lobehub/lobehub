import AppKit
import StreamLink

/// The home page's shared pieces: labels, status lines, glass, pictures.
enum HomeStyle {
  static func label(_ text: String, size: CGFloat = 13, weight: NSFont.Weight = .regular, color: NSColor = .labelColor,
                    lines: Int = 1) -> NSTextField {
    let field = lines == 1 ? NSTextField(labelWithString: text) : NSTextField(wrappingLabelWithString: text)
    field.font = .systemFont(ofSize: size, weight: weight)
    field.textColor = color
    field.maximumNumberOfLines = lines
    field.lineBreakMode = lines == 1 ? .byTruncatingTail : .byWordWrapping
    field.translatesAutoresizingMaskIntoConstraints = false
    return field
  }

  /// The green, or grey, dot before a computer's name.
  static func dot(online: Bool) -> NSView {
    let dot = NSView()
    dot.wantsLayer = true
    dot.layer?.cornerRadius = 3.5
    dot.layer?.backgroundColor = (online ? NSColor.systemGreen : NSColor.tertiaryLabelColor).cgColor
    dot.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([dot.widthAnchor.constraint(equalToConstant: 7), dot.heightAnchor.constraint(equalToConstant: 7)])
    return dot
  }

  /// "Online · Last time: Local network · 1 ms", or "Offline · 2 hours ago".
  static func status(_ device: HomeDevice, connection: LastConnection? = nil, now: Date = Date()) -> String {
    let line = baseStatus(device, connection: connection, now: now)
    return device.paired == true ? line + " · " + T("streaming.home.unattended") : line
  }

  private static func baseStatus(_ device: HomeDevice, connection: LastConnection?, now: Date) -> String {
    if device.online {
      guard let connection else { return T("streaming.home.online") }
      let route = T("streaming.home.route.\(connection.route)")
      let last = connection.rttMs.map { T("streaming.home.lastConnection", ["route": route, "ms": String(Int($0.rounded()))]) }
        ?? T("streaming.home.lastConnectionRoute", ["route": route])
      return T("streaming.home.online") + " · " + last
    }
    guard let seen = device.lastSeen else { return T("streaming.home.lastSeen", ["time": "—"]) }
    return T("streaming.home.lastSeen", ["time": relative(seen, now: now)])
  }

  static func relative(_ date: Date, now: Date = Date()) -> String {
    let formatter = RelativeDateTimeFormatter()
    formatter.unitsStyle = .short
    if let locale = ViewerStrings.shared.locale { formatter.locale = Locale(identifier: locale) }
    return formatter.localizedString(for: date, relativeTo: now)
  }

  /// Why a computer that is listed cannot be opened now; nil when it can.
  static func unavailableNote(_ device: HomeDevice) -> String? {
    if device.canStream { return nil }
    if !device.online { return T("streaming.home.offlineNote", ["name": device.name]) }
    if device.remoteControl == "off" { return T("streaming.home.remoteControlOff", ["name": device.name]) }
    return T("streaming.home.notRunning", ["name": device.name])
  }

  static func platformName(_ platform: String?) -> String? {
    switch platform {
    case "win32": "Windows"
    case "darwin": "macOS"
    case "linux": "Linux"
    default: nil
    }
  }

  /// A rounded glass panel around `content`: Liquid Glass on macOS 26 and later, the earlier material before.
  static func glass(_ content: NSView, cornerRadius: CGFloat) -> NSView {
    content.translatesAutoresizingMaskIntoConstraints = false
    if #available(macOS 26.0, *) {
      let glass = NSGlassEffectView()
      glass.cornerRadius = cornerRadius
      glass.contentView = content
      glass.translatesAutoresizingMaskIntoConstraints = false
      return glass
    }
    let panel = NSVisualEffectView()
    panel.material = .popover
    panel.blendingMode = .withinWindow
    panel.state = .active
    panel.wantsLayer = true
    panel.layer?.cornerRadius = cornerRadius
    panel.layer?.masksToBounds = true
    panel.translatesAutoresizingMaskIntoConstraints = false
    panel.addSubview(content)
    NSLayoutConstraint.activate([
      content.leadingAnchor.constraint(equalTo: panel.leadingAnchor), content.trailingAnchor.constraint(equalTo: panel.trailingAnchor),
      content.topAnchor.constraint(equalTo: panel.topAnchor), content.bottomAnchor.constraint(equalTo: panel.bottomAnchor),
    ])
    return panel
  }

  /// A capsule button: the accent-tinted one for the main action, plain for the others. Every button
  /// of a row is this one bezel at one control size, so they share a height.
  static func button(_ title: String, symbol: String?, primary: Bool = false, size: NSControl.ControlSize = .regular,
                     target: AnyObject?, action: Selector?) -> NSButton {
    let button = NSButton(title: title, target: target, action: action)
    if let symbol { button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil); button.imagePosition = title.isEmpty ? .imageOnly : .imageLeading }
    // VoiceOver reads the title, not the symbol's name ("Mac", "flash").
    if !title.isEmpty { button.setAccessibilityLabel(title) }
    button.controlSize = size
    if #available(macOS 26.0, *) {
      button.bezelStyle = .glass
      if primary { button.tintProminence = .primary }
    } else {
      button.bezelStyle = .push
    }
    if primary {
      button.bezelColor = .controlAccentColor
      button.keyEquivalent = "\r"
    }
    button.translatesAutoresizingMaskIntoConstraints = false
    return button
  }

  /// A computer's picture: its last frame, else a stand-in for its kind.
  static func picture(_ thumbnail: URL?, platform: String?, name: String = "") -> NSImage? {
    if let thumbnail, let image = NSImage(contentsOf: thumbnail) { return image }
    return placeholder(platform: platform, name: name)
  }

  /// The SF Symbol for a computer: a PC, a MacBook (by its name), else a desktop Mac.
  static func symbol(platform: String?, name: String) -> String {
    if platform == "win32" { return "pc" }
    return name.localizedCaseInsensitiveContains("macbook") ? "laptopcomputer" : "desktopcomputer"
  }

  /// No picture yet: nothing (the picture view's quiet fill shows, with the computer's symbol on it).
  static func placeholder(platform: String?, name: String = "") -> NSImage? { nil }
}

/// A picture that fills its frame (cropped to its shape), with rounded corners.
final class PictureView: NSView {
  var image: NSImage? { didSet { layer?.contents = image; glyph.isHidden = image != nil } }
  var dimmed = false { didSet { layer?.opacity = dimmed ? 0.4 : 1 } }
  /// The quiet fill behind a picture; off for an app icon, which has its own shape.
  var fill = true { didSet { needsDisplay = true } }
  /// Shown on the fill while there is no picture: the computer's kind, at a size for this view.
  private let glyph = NSImageView()

  func placeholder(symbol: String, pointSize: CGFloat, offsetY: CGFloat = 0) {
    glyph.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
    glyph.symbolConfiguration = .init(pointSize: pointSize, weight: .ultraLight)
    glyph.contentTintColor = .tertiaryLabelColor
    glyph.isHidden = image != nil
    glyphOffset.constant = offsetY
  }
  private var glyphOffset: NSLayoutConstraint!

  init(cornerRadius: CGFloat) {
    super.init(frame: .zero)
    wantsLayer = true
    layer?.cornerRadius = cornerRadius
    layer?.cornerCurve = .continuous
    layer?.masksToBounds = true
    layer?.contentsGravity = .resizeAspectFill
    translatesAutoresizingMaskIntoConstraints = false
    glyph.translatesAutoresizingMaskIntoConstraints = false
    glyph.isHidden = true
    addSubview(glyph)
    glyphOffset = glyph.centerYAnchor.constraint(equalTo: centerYAnchor)
    NSLayoutConstraint.activate([glyph.centerXAnchor.constraint(equalTo: centerXAnchor), glyphOffset])
  }

  override var wantsUpdateLayer: Bool { true }

  override func updateLayer() {
    effectiveAppearance.performAsCurrentDrawingAppearance { layer?.backgroundColor = fill ? NSColor.quinaryLabel.cgColor : NSColor.clear.cgColor }
  }

  required init?(coder: NSCoder) { fatalError() }
}
