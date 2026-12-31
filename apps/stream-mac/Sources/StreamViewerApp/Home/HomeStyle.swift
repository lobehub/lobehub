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

  /// A capsule button: the accent-filled one for the main action, glass for the others.
  static func button(_ title: String, symbol: String?, primary: Bool = false, target: AnyObject?, action: Selector?) -> NSButton {
    let button = NSButton(title: title, target: target, action: action)
    if let symbol { button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil); button.imagePosition = .imageLeading }
    // VoiceOver reads the title, not the symbol's name ("Mac", "flash").
    button.setAccessibilityLabel(title)
    button.controlSize = .large
    button.bezelStyle = .push
    if primary {
      button.bezelColor = .controlAccentColor
      button.keyEquivalent = "\r"
    } else if #available(macOS 26.0, *) {
      button.bezelStyle = .glass
    }
    button.translatesAutoresizingMaskIntoConstraints = false
    return button
  }

  /// A computer's picture: its last frame, else a stand-in for its kind.
  static func picture(_ thumbnail: URL?, platform: String?) -> NSImage {
    if let thumbnail, let image = NSImage(contentsOf: thumbnail) { return image }
    return placeholder(platform: platform)
  }

  static func placeholder(platform: String?) -> NSImage {
    let colors: [NSColor] = platform == "win32"
      ? [NSColor(red: 0.13, green: 0.36, blue: 0.86, alpha: 1), NSColor(red: 0.05, green: 0.12, blue: 0.36, alpha: 1)]
      : [NSColor(red: 0.97, green: 0.55, blue: 0.42, alpha: 1), NSColor(red: 0.42, green: 0.29, blue: 0.77, alpha: 1)]
    return NSImage(size: NSSize(width: 320, height: 200), flipped: false) { rect in
      NSGradient(colors: colors)?.draw(in: rect, angle: -60)
      return true
    }
  }
}

/// A picture that fills its frame (cropped to its shape), with rounded corners.
final class PictureView: NSView {
  var image: NSImage? { didSet { layer?.contents = image } }
  var dimmed = false { didSet { layer?.opacity = dimmed ? 0.4 : 1 } }

  init(cornerRadius: CGFloat) {
    super.init(frame: .zero)
    wantsLayer = true
    layer?.cornerRadius = cornerRadius
    layer?.cornerCurve = .continuous
    layer?.masksToBounds = true
    layer?.contentsGravity = .resizeAspectFill
    layer?.backgroundColor = NSColor.quaternaryLabelColor.cgColor
    translatesAutoresizingMaskIntoConstraints = false
  }

  required init?(coder: NSCoder) { fatalError() }
}
