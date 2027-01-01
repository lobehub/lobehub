import AppKit
import StreamLink

/// One pairing of this device as LobeHub reports it (pair-state).
public struct HomePairState: Equatable, Sendable {
  public var deviceId: String
  public var sessionId: String?
  /// connecting, code, paired or failed.
  public var stage: String
  public var code: String?
  public var reason: String?

  public init(deviceId: String, sessionId: String? = nil, stage: String, code: String? = nil, reason: String? = nil) {
    self.deviceId = deviceId; self.sessionId = sessionId; self.stage = stage; self.code = code; self.reason = reason
  }
}

/// "Pair with …" (design "LobeHub Remote 首页", sheet): the six digits to check on the other
/// computer while it asks there, then paired or why not.
final class HomePairSheet: NSObject {
  let device: HomeDevice
  var onCancel: ((_ sessionId: String?) -> Void)?
  var onOpenDesktop: ((HomeDevice) -> Void)?
  var onTryAgain: ((HomeDevice) -> Void)?
  var onClose: (() -> Void)?
  private(set) var state: HomePairState
  private let panel: NSPanel
  /// An older LobeHub never answers a pairing asked from here: give up instead of waiting forever.
  private var stall: Timer?
  static let stallSeconds: TimeInterval = 20

  init(device: HomeDevice) {
    self.device = device
    state = HomePairState(deviceId: device.id, stage: "connecting")
    panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 440, height: 300), styleMask: [.titled, .docModalWindow], backing: .buffered, defer: true)
    super.init()
    render()
  }

  func present(over window: NSWindow) {
    window.beginSheet(panel)
    armStall()
  }

  func update(_ next: HomePairState) {
    guard next.deviceId == device.id else { return }
    // A cancel ends the session: nothing to say about it.
    if next.stage == "failed", ["pair_cancelled", "cancelled"].contains(next.reason ?? "") { return close() }
    state = next
    if next.stage != "connecting" { stall?.invalidate() }
    render()
  }

  func close() {
    stall?.invalidate()
    panel.sheetParent?.endSheet(panel)
    onClose?()
  }

  private func armStall() {
    stall?.invalidate()
    stall = Timer.scheduledTimer(withTimeInterval: Self.stallSeconds, repeats: false) { [weak self] _ in
      guard let self, self.state.stage == "connecting" else { return }
      self.state = HomePairState(deviceId: self.device.id, sessionId: self.state.sessionId, stage: "failed", reason: "no_answer")
      self.render()
    }
  }

  private func render() {
    let name = device.name
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 6
    stack.edgeInsets = NSEdgeInsets(top: 24, left: 24, bottom: 24, right: 24)
    stack.translatesAutoresizingMaskIntoConstraints = false

    let (symbol, tint): (String, NSColor) = switch state.stage {
    case "paired": ("checkmark", .systemGreen)
    case "failed": ("exclamationmark", .systemOrange)
    default: ("key.fill", .controlAccentColor)
    }
    let badges = HomePairBadges(here: "desktopcomputer", there: HomeStyle.symbol(platform: device.platform, name: name), symbol: symbol, tint: tint)
    stack.addArrangedSubview(badges)
    stack.setCustomSpacing(16, after: badges)

    let title: String
    let note: String
    switch state.stage {
    case "paired":
      title = T("streaming.home.pairPairedTitle", ["name": name])
      note = T("streaming.home.pairPairedNote", ["name": name])
    case "failed":
      title = T("streaming.home.pairFailedTitle", ["name": name])
      note = switch state.reason {
      case "denied": T("streaming.home.pairFailedDenied", ["name": name])
      case "pair_unsupported": T("streaming.home.pairFailedOutdated", ["name": name])
      case "identity_changed": T("streaming.home.pairFailedIdentity", ["name": name])
      case "viewing": T("streaming.home.pairFailedViewing", ["name": name])
      default: T("streaming.home.pairFailedOther", ["name": name])
      }
    default:
      title = T("streaming.home.pairTitle", ["name": name])
      note = T("streaming.home.pairCodeNote", ["name": name])
    }
    let heading = HomeStyle.label(title, size: 15, weight: .semibold)
    heading.alignment = .center
    let body = HomeStyle.label(note, color: .secondaryLabelColor, lines: 3)
    body.alignment = .center
    body.preferredMaxLayoutWidth = 392
    stack.addArrangedSubview(heading)
    stack.addArrangedSubview(body)

    if state.stage == "code" || state.stage == "connecting" {
      let digits = state.code.map { "\($0.prefix(3)) \($0.suffix(3))" } ?? "––– –––"
      let code = HomeStyle.label(digits, size: 40, weight: .semibold, color: state.code == nil ? .tertiaryLabelColor : .labelColor)
      code.font = .monospacedDigitSystemFont(ofSize: 40, weight: .semibold)
      stack.setCustomSpacing(18, after: body)
      stack.addArrangedSubview(code)
      let spinner = NSProgressIndicator()
      spinner.style = .spinning
      spinner.controlSize = .small
      spinner.startAnimation(nil)
      let waiting = HomeStyle.label(T(state.stage == "code" ? "streaming.home.pairWaiting" : "streaming.home.pairConnecting", ["name": name]),
                                    size: 12, color: .tertiaryLabelColor)
      let row = NSStackView(views: [spinner, waiting])
      row.spacing = 6
      stack.addArrangedSubview(row)
    }

    let buttons = NSStackView()
    buttons.spacing = 8
    switch state.stage {
    case "paired":
      buttons.addArrangedSubview(HomeStyle.button(T("streaming.home.done"), symbol: nil, size: .regular, target: self, action: #selector(done)))
      buttons.addArrangedSubview(HomeStyle.button(T("streaming.home.openDesktop"), symbol: nil, primary: true, size: .regular, target: self,
                                                  action: #selector(openDesktop)))
    case "failed":
      buttons.addArrangedSubview(HomeStyle.button(T("streaming.home.done"), symbol: nil, size: .regular, target: self, action: #selector(done)))
      buttons.addArrangedSubview(HomeStyle.button(T("streaming.home.tryAgain"), symbol: nil, primary: true, size: .regular, target: self,
                                                  action: #selector(tryAgain)))
    default:
      buttons.addArrangedSubview(HomeStyle.button(T("streaming.home.cancel"), symbol: nil, size: .regular, target: self, action: #selector(cancel)))
    }
    let footer = NSStackView(views: [NSView(), buttons])
    stack.setCustomSpacing(24, after: stack.arrangedSubviews.last!)
    stack.addArrangedSubview(footer)

    let root = NSView()
    root.addSubview(stack)
    NSLayoutConstraint.activate([
      root.widthAnchor.constraint(equalToConstant: 440),
      stack.topAnchor.constraint(equalTo: root.topAnchor), stack.bottomAnchor.constraint(equalTo: root.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: root.leadingAnchor), stack.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      footer.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -48),
      body.widthAnchor.constraint(lessThanOrEqualToConstant: 392),
    ])
    panel.contentView = root
    panel.setContentSize(root.fittingSize)
  }

  @objc private func cancel() {
    onCancel?(state.sessionId)
    close()
  }

  @objc private func done() { close() }

  @objc private func openDesktop() {
    close()
    onOpenDesktop?(device)
  }

  @objc private func tryAgain() {
    state = HomePairState(deviceId: device.id, stage: "connecting")
    render()
    armStall()
    onTryAgain?(device)
  }
}

/// This Mac ··· what the sheet says ··· the other computer.
private final class HomePairBadges: NSStackView {
  init(here: String, there: String, symbol: String, tint: NSColor) {
    super.init(frame: .zero)
    spacing = 8
    alignment = .centerY
    addArrangedSubview(Self.device(here))
    addArrangedSubview(Self.dash())
    addArrangedSubview(Self.center(symbol, tint: tint))
    addArrangedSubview(Self.dash())
    addArrangedSubview(Self.device(there))
  }

  required init?(coder: NSCoder) { fatalError() }

  private static func device(_ symbol: String) -> NSView {
    let box = NSView()
    box.wantsLayer = true
    box.layer?.cornerRadius = 12
    box.layer?.cornerCurve = .continuous
    box.layer?.backgroundColor = NSColor.quaternarySystemFill.cgColor
    let icon = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil) ?? NSImage())
    icon.symbolConfiguration = .init(pointSize: 20, weight: .regular)
    icon.contentTintColor = .secondaryLabelColor
    return framed(icon, in: box, size: 44)
  }

  private static func center(_ symbol: String, tint: NSColor) -> NSView {
    let box = NSView()
    box.wantsLayer = true
    box.layer?.cornerRadius = 22
    box.layer?.backgroundColor = tint.cgColor
    let icon = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil) ?? NSImage())
    icon.symbolConfiguration = .init(pointSize: 18, weight: .semibold)
    icon.contentTintColor = .white
    return framed(icon, in: box, size: 44)
  }

  private static func framed(_ icon: NSImageView, in box: NSView, size: CGFloat) -> NSView {
    box.translatesAutoresizingMaskIntoConstraints = false
    icon.translatesAutoresizingMaskIntoConstraints = false
    box.addSubview(icon)
    NSLayoutConstraint.activate([
      box.widthAnchor.constraint(equalToConstant: size), box.heightAnchor.constraint(equalToConstant: size),
      icon.centerXAnchor.constraint(equalTo: box.centerXAnchor), icon.centerYAnchor.constraint(equalTo: box.centerYAnchor),
    ])
    return box
  }

  private static func dash() -> NSView {
    let line = NSView()
    line.wantsLayer = true
    let shape = CAShapeLayer()
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 0, y: 0.75))
    path.addLine(to: CGPoint(x: 24, y: 0.75))
    shape.path = path
    shape.strokeColor = NSColor.tertiaryLabelColor.cgColor
    shape.lineWidth = 1.5
    shape.lineDashPattern = [3, 3]
    line.layer?.addSublayer(shape)
    line.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([line.widthAnchor.constraint(equalToConstant: 24), line.heightAnchor.constraint(equalToConstant: 2)])
    return line
  }
}
