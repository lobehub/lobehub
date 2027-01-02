import AppKit
import StreamHelper

/// LobeHub's consent panels (design board "stream consent window"), drawn natively: the app says
/// what each one shows and decides what the answer means; this only draws them and reports what was
/// pressed. Call on the main thread.
@MainActor
final class ConsentPanels {
  /// What was pressed in panel `requestId`; nil: it was closed.
  var answer: ((_ requestId: Int, _ choice: String?) -> Void)?
  private var open: [Int: ConsentPanel] = [:]

  func handle(_ command: ConsentPanelCommand) {
    switch command {
    case let .show(id, content):
      open.removeValue(forKey: id)?.close()
      let panel = ConsentPanel(content: content) { [weak self] choice in self?.finish(id, choice) }
      open[id] = panel
      panel.present()
    case let .dismiss(id): open.removeValue(forKey: id)?.close()
    case .dismissAll:
      let panels = open.values
      open = [:]
      panels.forEach { $0.close() }
    }
  }

  private func finish(_ id: Int, _ choice: String?) {
    guard let panel = open.removeValue(forKey: id) else { return }
    panel.close()
    answer?(id, choice)
  }
}

/// One consent panel: who asks for what, the digits to compare, why this one is unusual, and the
/// answers, stacked like a macOS alert. Escape refuses; Return and Space do nothing, so no answer is
/// given by a stray key. The window, its corners and its shadow are the system's.
@MainActor
private final class ConsentPanel: NSObject, NSWindowDelegate {
  private static let width: CGFloat = 340
  private let content: ConsentPanelContent
  private let chosen: (String?) -> Void
  private let panel: NSPanel
  private let timerLabel = NSTextField(labelWithString: "")
  private var timer: Timer?

  init(content: ConsentPanelContent, chosen: @escaping (String?) -> Void) {
    self.content = content
    self.chosen = chosen
    panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: Self.width, height: 400),
                    styleMask: [.titled, .closable, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: false)
    super.init()
    panel.title = content.windowTitle
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
      panel.standardWindowButton(button)?.isHidden = true
    }
    panel.isMovableByWindowBackground = true
    panel.becomesKeyOnlyIfNeeded = false
    panel.isReleasedWhenClosed = false
    panel.hidesOnDeactivate = false
    panel.level = .modalPanel
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.delegate = self
    panel.effectiveAppearance.performAsCurrentDrawingAppearance { self.panel.contentView = self.makeContent() }
    panel.setContentSize(NSSize(width: Self.width, height: panel.contentView!.fittingSize.height))
  }

  func present() {
    tick()
    timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
    // A non-activating panel: it takes the keyboard and the first click without pulling the helper
    // (or LobeHub) in front of what the person is doing.
    panel.center()
    panel.makeKeyAndOrderFront(nil)
    panel.orderFrontRegardless()
    // No button holds the keyboard: Space or Return answers nothing; Escape refuses.
    panel.makeFirstResponder(nil)
  }

  func close() {
    timer?.invalidate()
    timer = nil
    panel.delegate = nil
    panel.close()
  }

  // Cmd-W and the like: closed without an answer.
  nonisolated func windowShouldClose(_ sender: NSWindow) -> Bool {
    MainActor.assumeIsolated { chosen(nil) }
    return false
  }

  @objc private func pressed(_ sender: NSButton) { chosen(sender.identifier?.rawValue) }

  private func tick() {
    let seconds = max(0, Int((content.expiresAt / 1000 - Date().timeIntervalSince1970).rounded(.up)))
    timerLabel.stringValue = content.timer.replacingOccurrences(of: "{s}", with: String(seconds))
  }

  // MARK: - Layout

  private func makeContent() -> NSView {
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 0
    stack.edgeInsets = NSEdgeInsets(top: 28, left: 24, bottom: 18, right: 24)
    let inner = Self.width - 48

    stack.addArrangedSubview(handshake())
    stack.setCustomSpacing(18, after: stack.arrangedSubviews.last!)

    let eyebrow = label(content.eyebrow, size: 11, weight: content.eyebrowTone == nil ? .regular : .medium,
                        color: content.eyebrowTone == nil ? .tertiaryLabelColor : .systemOrange, width: inner)
    stack.addArrangedSubview(eyebrow)
    stack.setCustomSpacing(4, after: eyebrow)
    let message = label(content.message, size: 15, weight: .semibold, color: .labelColor, width: inner)
    stack.addArrangedSubview(message)
    stack.setCustomSpacing(4, after: message)
    let detail = label(content.detail, size: 13, weight: .regular, color: .secondaryLabelColor, width: inner)
    stack.addArrangedSubview(detail)
    var last: NSView = detail

    if let note = content.note {
      let view = noteView(note, width: inner)
      stack.setCustomSpacing(14, after: last)
      stack.addArrangedSubview(view)
      view.widthAnchor.constraint(equalToConstant: inner).isActive = true
      last = view
    }
    if let code = content.code {
      let digits = NSTextField(labelWithString: code)
      digits.attributedStringValue = NSAttributedString(string: code, attributes: [
        .font: NSFont.monospacedDigitSystemFont(ofSize: 40, weight: .medium), .kern: 2, .foregroundColor: NSColor.labelColor,
      ])
      digits.setAccessibilityLabel(code.replacingOccurrences(of: " ", with: ""))
      stack.setCustomSpacing(18, after: last)
      stack.addArrangedSubview(digits)
      last = digits
      if let question = content.codeQuestion {
        let view = label(question, size: 11, weight: .regular, color: .tertiaryLabelColor, width: inner)
        stack.setCustomSpacing(6, after: last)
        stack.addArrangedSubview(view)
        last = view
      }
    }

    let actions = NSStackView()
    actions.orientation = .vertical
    actions.spacing = 8
    for action in content.actions {
      let button = NSButton(title: action.label, target: self, action: #selector(pressed(_:)))
      button.identifier = NSUserInterfaceItemIdentifier(action.choice)
      button.bezelStyle = .push
      button.controlSize = .large
      switch action.tone {
      case "primary":
        if #available(macOS 26.0, *) { button.tintProminence = .primary } else { button.bezelColor = .controlAccentColor }
      case "quiet": button.isBordered = false; button.contentTintColor = .secondaryLabelColor
      default: break
      }
      if action.choice == "deny" { button.keyEquivalent = "\u{1b}" }
      actions.addArrangedSubview(button)
      button.widthAnchor.constraint(equalTo: actions.widthAnchor).isActive = true
    }
    stack.setCustomSpacing(20, after: last)
    stack.addArrangedSubview(actions)
    actions.widthAnchor.constraint(equalToConstant: inner).isActive = true

    timerLabel.font = .systemFont(ofSize: 11)
    timerLabel.textColor = .tertiaryLabelColor
    timerLabel.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    stack.setCustomSpacing(10, after: actions)
    stack.addArrangedSubview(timerLabel)
    return stack
  }

  private func label(_ text: String, size: CGFloat, weight: NSFont.Weight, color: NSColor, width: CGFloat) -> NSTextField {
    let field = NSTextField(wrappingLabelWithString: text)
    field.font = .systemFont(ofSize: size, weight: weight)
    field.textColor = color
    field.alignment = .center
    field.isSelectable = false
    field.preferredMaxLayoutWidth = width
    return field
  }

  private func noteView(_ note: ConsentPanelContent.Note, width: CGFloat) -> NSView {
    let warning = note.tone == "warning"
    let text = NSMutableAttributedString(string: note.title, attributes: [
      .font: NSFont.systemFont(ofSize: 12, weight: .semibold), .foregroundColor: NSColor.labelColor,
    ])
    text.append(NSAttributedString(string: note.body, attributes: [
      .font: NSFont.systemFont(ofSize: 12), .foregroundColor: warning ? NSColor.labelColor : NSColor.secondaryLabelColor,
    ]))
    let field = NSTextField(wrappingLabelWithString: "")
    field.attributedStringValue = text
    field.isSelectable = false
    field.preferredMaxLayoutWidth = width - 24
    let box = NSView()
    box.wantsLayer = true
    box.layer?.cornerRadius = 10
    box.layer?.backgroundColor = (warning ? NSColor.systemOrange.withAlphaComponent(0.12) : NSColor.quaternarySystemFill).cgColor
    field.translatesAutoresizingMaskIntoConstraints = false
    box.addSubview(field)
    NSLayoutConstraint.activate([
      field.topAnchor.constraint(equalTo: box.topAnchor, constant: 9),
      field.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -9),
      field.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 12),
      field.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -12),
    ])
    return box
  }

  /// The viewer, LobeHub, this device: who is asking, through what, for what.
  private func handshake() -> NSView {
    let viewer = deviceTile("display", badge: content.viewerChanged)
    let here = deviceTile(content.here == "smartphone" ? "iphone" : content.here == "monitor" ? "display" : "laptopcomputer", badge: false)
    let app = NSImageView(image: HostChecklistWindow.lobeHubIcon())
    app.imageScaling = .scaleProportionallyUpOrDown
    app.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([app.widthAnchor.constraint(equalToConstant: 60), app.heightAnchor.constraint(equalToConstant: 60)])
    let row = NSStackView(views: [viewer, dash(), app, dash(), here])
    row.alignment = .centerY
    row.spacing = 2
    return row
  }

  private func deviceTile(_ symbol: String, badge: Bool) -> NSView {
    let tile = NSView()
    tile.wantsLayer = true
    tile.layer?.cornerRadius = 12
    tile.layer?.backgroundColor = NSColor.quaternarySystemFill.cgColor
    let image = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil) ?? NSImage())
    image.symbolConfiguration = .init(pointSize: 19, weight: .regular)
    image.contentTintColor = .secondaryLabelColor
    image.translatesAutoresizingMaskIntoConstraints = false
    tile.addSubview(image)
    tile.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      tile.widthAnchor.constraint(equalToConstant: 44), tile.heightAnchor.constraint(equalToConstant: 44),
      image.centerXAnchor.constraint(equalTo: tile.centerXAnchor), image.centerYAnchor.constraint(equalTo: tile.centerYAnchor),
    ])
    guard badge else { return tile }
    let mark = NSImageView(image: NSImage(systemSymbolName: "exclamationmark.circle.fill", accessibilityDescription: nil) ?? NSImage())
    mark.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 16, weight: .semibold)
      .applying(.init(paletteColors: [.white, .systemOrange]))
    mark.translatesAutoresizingMaskIntoConstraints = false
    let holder = NSView()
    holder.translatesAutoresizingMaskIntoConstraints = false
    holder.addSubview(tile)
    holder.addSubview(mark)
    NSLayoutConstraint.activate([
      tile.topAnchor.constraint(equalTo: holder.topAnchor), tile.bottomAnchor.constraint(equalTo: holder.bottomAnchor),
      tile.leadingAnchor.constraint(equalTo: holder.leadingAnchor), tile.trailingAnchor.constraint(equalTo: holder.trailingAnchor),
      mark.centerXAnchor.constraint(equalTo: tile.trailingAnchor, constant: -3),
      mark.centerYAnchor.constraint(equalTo: tile.bottomAnchor, constant: -3),
    ])
    return holder
  }

  private func dash() -> NSView {
    let view = NSView()
    view.wantsLayer = true
    let line = CAShapeLayer()
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 0, y: 1))
    path.addLine(to: CGPoint(x: 22, y: 1))
    line.path = path
    line.strokeColor = NSColor.separatorColor.cgColor
    line.lineWidth = 1.5
    line.lineDashPattern = [3, 3]
    view.layer?.addSublayer(line)
    view.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([view.widthAnchor.constraint(equalToConstant: 22), view.heightAnchor.constraint(equalToConstant: 2)])
    return view
  }
}
