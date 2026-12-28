import AppKit
import StreamProtocol

/// The viewer's title bar, laid out as the Electron viewer's (WindowTitleBar + ViewerActions): the
/// traffic lights, the source picker, the window picker and the title on the left; the actions, the
/// connection dot and Pin on top on the right. A compact unified toolbar, so the row is 38 points
/// high like Electron's and the window still drags by it.
final class ViewerToolbar: NSObject, NSToolbarDelegate, NSMenuDelegate {
  let toolbar = NSToolbar(identifier: "lobehub.remote.viewer")

  var onSelect: ((StreamSource) -> Void)?
  var onListWindows: (() -> Void)?
  var onAction: ((ViewerToolbarState.Action) -> Void)?
  var onDeviceButton: ((InputMessage.DeviceButton.Name) -> Void)?
  var onQuality: ((StreamQuality) -> Void)?
  var onClipboardSend: (() -> Void)?
  var onClipboardFetch: (() -> Void)?
  var onClipboardSync: ((Bool) -> Void)?
  var onPopOut: ((WindowEntry) -> Void)?
  var onPin: ((Bool) -> Void)?

  private(set) var state = ViewerToolbarState()
  private let deviceName: String
  private let leading = NSStackView()
  private let trailing = NSStackView()
  private let source = NSPopUpButton(frame: .zero, pullsDown: false)
  private let windowPicker = ToolbarButton(symbol: "macwindow", tooltip: T("streaming.window.title"))
  private let title = NSTextField(labelWithString: "")
  private let actions = NSStackView()
  private let dot = ConnectionDot()
  private let pin = ToolbarButton(symbol: "pin", tooltip: "")
  private var buttons: [ViewerToolbarState.Action: ToolbarButton] = [:]
  private var windows: [WindowEntry] = []
  private var windowsListed = false
  private var simulators: [SimulatorEntry] = []
  private var phones: [AndroidEntry] = []
  private var display = ControlMessage.Sources.Display(available: true)
  private var pinned = false

  private static let leadingId = NSToolbarItem.Identifier("leading")
  private static let trailingId = NSToolbarItem.Identifier("trailing")

  init(deviceName: String) {
    self.deviceName = deviceName
    super.init()
    source.isBordered = false
    source.controlSize = .small
    source.font = .systemFont(ofSize: 12, weight: .medium)
    source.target = self
    source.action = #selector(sourcePicked)
    source.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      source.widthAnchor.constraint(greaterThanOrEqualToConstant: 120), source.widthAnchor.constraint(lessThanOrEqualToConstant: 280),
    ])
    windowPicker.menuToShow = { [weak self] in self?.windowMenu() }
    title.font = .systemFont(ofSize: 12)
    title.textColor = .secondaryLabelColor
    title.lineBreakMode = .byTruncatingTail
    title.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    title.stringValue = deviceName
    pin.onPress = { [weak self] in self?.togglePin() }
    updatePin()
    actions.spacing = 2
    for (stack, views) in [(leading, [source, windowPicker, title]), (trailing, [actions, dot, pin])] {
      stack.orientation = .horizontal
      stack.spacing = 4
      stack.alignment = .centerY
      views.forEach { stack.addArrangedSubview($0) }
    }
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    toolbar.allowsUserCustomization = false
    toolbar.showsBaselineSeparator = true
    rebuildSources()
    apply(state)
  }

  func toolbarDefaultItemIdentifiers(_: NSToolbar) -> [NSToolbarItem.Identifier] { [Self.leadingId, .flexibleSpace, Self.trailingId] }
  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(toolbar) }

  func toolbar(_: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar _: Bool) -> NSToolbarItem? {
    let item = NSToolbarItem(itemIdentifier: id)
    item.view = id == Self.leadingId ? leading : trailing
    return item
  }

  /// The narrowest the title bar can be with every control shown.
  var minimumWidth: CGFloat { 80 + leading.fittingSize.width + trailing.fittingSize.width + 24 }

  // MARK: - State

  func apply(_ next: ViewerToolbarState) {
    let moved = next.source != state.source
    state = next
    if moved { selectCurrent() }
    dot.connection = next.connection
    switch next.windowPicker {
    case .hidden: windowPicker.isHidden = true
    case let .shown(active): windowPicker.isHidden = false; windowPicker.active = active
    }
    source.isEnabled = next.connection != .ended && (!simulators.isEmpty || !phones.isEmpty || display.available)
    let wanted = next.items.map(\.action)
    if wanted != actions.arrangedSubviews.compactMap({ view in buttons.first { $0.value === view }?.key }) {
      actions.arrangedSubviews.forEach { $0.removeFromSuperview() }
      for action in wanted { actions.addArrangedSubview(button(for: action)) }
    }
    for item in next.items {
      guard let button = buttons[item.action] else { continue }
      button.isEnabled = item.enabled
      button.active = item.active
      decorate(button, item.action)
    }
  }

  func show(title text: String) { title.stringValue = text }

  func show(windows next: [WindowEntry]) {
    windows = next
    windowsListed = true
  }

  func show(sources next: ControlMessage.Sources) {
    display = next.display
    simulators = next.simulators
    phones = next.android ?? []
    rebuildSources()
    apply(state)
  }

  // MARK: - Buttons

  private func button(for action: ViewerToolbarState.Action) -> ToolbarButton {
    if let existing = buttons[action] { return existing }
    let button = ToolbarButton(symbol: "circle", tooltip: "")
    switch action {
    case .clipboard: button.menuToShow = { [weak self] in self?.clipboardMenu() }
    case .deviceButtons: button.menuToShow = { [weak self] in self?.deviceButtonsMenu() }
    case .quality: button.menuToShow = { [weak self] in self?.qualityMenu() }
    case .back: button.onPress = { [weak self] in self?.onDeviceButton?(.back) }
    case .home: button.onPress = { [weak self] in self?.onDeviceButton?(.home) }
    case .recents: button.onPress = { [weak self] in self?.onDeviceButton?(.appSwitch) }
    default: button.onPress = { [weak self] in self?.onAction?(action) }
    }
    buttons[action] = button
    return button
  }

  /// Icon and tooltip per action and state, as lucide's in the Electron viewer.
  private func decorate(_ button: ToolbarButton, _ action: ViewerToolbarState.Action) {
    switch action {
    case .fit: button.setSymbol("viewfinder"); button.setTooltip(T("streaming.fitWindow"))
    case .sound:
      button.setSymbol(state.sound ? "speaker.wave.2" : "speaker.slash")
      button.setTooltip(T(state.sound ? "streaming.sound.on" : "streaming.sound.off"))
    case .clipboard: button.setSymbol("clipboard"); button.setTooltip(T("streaming.clipboard.title"))
    case .back: button.setSymbol("arrow.left"); button.setTooltip(T("streaming.keys.back"))
    case .home: button.setSymbol("house"); button.setTooltip(T("streaming.keys.home"))
    case .recents: button.setSymbol("square.3.layers.3d"); button.setTooltip(T("streaming.keys.appSwitch"))
    case .deviceFrame:
      button.setSymbol("rotate.3d")
      button.setTooltip(T(state.bodyShown ? "streaming.body.hide" : "streaming.body.show"))
    case .fold:
      button.setSymbol(state.unfolded ? "rectangle.portrait" : "rectangle.split.2x1")
      button.setTooltip(T(state.unfolded ? "streaming.fold.close" : "streaming.fold.open"))
    case .deviceButtons: button.setSymbol("iphone"); button.setTooltip(T("streaming.keys.title"))
    case .quality:
      button.setSymbol("slider.horizontal.3")
      button.setTooltip(state.qualityOutdated ? T("streaming.quality.outdated", ["name": deviceName]) : T("streaming.quality.title"))
    case .stats:
      button.setSymbol("waveform.path.ecg")
      button.setTooltip(T(state.statsShown ? "streaming.stats.hide" : "streaming.stats.show"))
    }
  }

  private func togglePin() {
    pinned.toggle()
    updatePin()
    onPin?(pinned)
  }

  private func updatePin() {
    pin.setSymbol(pinned ? "pin.slash" : "pin")
    pin.active = pinned
    pin.setTooltip(pinned ? "Unpin" : "Pin on top")
  }

  // MARK: - Menus

  private func clipboardMenu() -> NSMenu {
    let menu = NSMenu()
    menu.addItem(item(T("streaming.clipboard.send"), symbol: "doc.on.clipboard") { [weak self] in self?.onClipboardSend?() })
    menu.addItem(item(T("streaming.clipboard.fetch"), symbol: "arrow.down.doc") { [weak self] in self?.onClipboardFetch?() })
    if state.syncOffered {
      menu.addItem(.separator())
      let sync = item(T("streaming.clipboard.sync"), symbol: "arrow.triangle.2.circlepath") { [weak self] in
        guard let self else { return }
        self.onClipboardSync?(!(self.state.clipboardSync ?? false))
      }
      sync.state = state.clipboardSync == true ? .on : .off
      menu.addItem(sync)
    }
    return menu
  }

  private func deviceButtonsMenu() -> NSMenu {
    let menu = NSMenu()
    for name in state.deviceButtons {
      let (key, symbol): (String, String) = switch name {
      case .home: ("streaming.keys.home", "house")
      case .lock: ("streaming.keys.lock", "lock")
      case .volumeUp: ("streaming.keys.volumeUp", "speaker.wave.2")
      case .volumeDown: ("streaming.keys.volumeDown", "speaker.wave.1")
      case .back: ("streaming.keys.back", "arrow.left")
      case .appSwitch: ("streaming.keys.appSwitch", "square.3.layers.3d")
      default: ("streaming.keys.title", "circle")
      }
      menu.addItem(item(T(key), symbol: symbol) { [weak self] in self?.onDeviceButton?(name) })
    }
    return menu
  }

  private func qualityMenu() -> NSMenu {
    let menu = NSMenu()
    for (index, group) in state.qualityGroups.enumerated() {
      if index > 0, group.kind == .maxBitrate { menu.addItem(.separator()) }
      let heading = switch group.kind {
      case .maxShortSide: T("streaming.quality.resolution")
      case .scale: T("streaming.quality.scale")
      case .maxBitrate: T("streaming.quality.maxBitrate")
      }
      menu.addItem(NSMenuItem.sectionHeader(title: heading))
      for value in group.values {
        let label: String = switch (group.kind, value) {
        case (_, nil): T("streaming.quality.auto")
        case let (.maxShortSide, v?): "\(v)p"
        case (.scale, 2?): T("streaming.quality.scaleSharp")
        case (.scale, _?): T("streaming.quality.scaleStandard")
        case let (.maxBitrate, v?): "\(v / 1_000_000) Mbps"
        }
        let choice = item(label) { [weak self] in
          guard let self else { return }
          var next = self.state.quality
          switch group.kind {
          case .maxShortSide: next.maxShortSide = value
          case .scale: next.scale = value
          case .maxBitrate: next.maxBitrate = value
          }
          self.onQuality?(next)
        }
        choice.state = group.selected == value ? .on : .off
        menu.addItem(choice)
      }
    }
    return menu
  }

  private func windowMenu() -> NSMenu {
    onListWindows?()
    let menu = NSMenu()
    menu.delegate = self
    let whole = item(T("streaming.window.desktop"), symbol: "display") { [weak self] in self?.onSelect?(.display) }
    whole.state = state.source == .display ? .on : .off
    menu.addItem(whole)
    menu.addItem(.separator())
    if !windowsListed {
      let loading = NSMenuItem(title: T("streaming.window.loading"), action: nil, keyEquivalent: "")
      loading.isEnabled = false
      menu.addItem(loading)
    } else if windows.isEmpty {
      let empty = NSMenuItem(title: T("streaming.window.empty"), action: nil, keyEquivalent: "")
      empty.isEnabled = false
      menu.addItem(empty)
    }
    for window in windows {
      let row = item(window.title.isEmpty ? window.app : window.title) { [weak self] in self?.onSelect?(.window(windowId: window.id)) }
      if !window.title.isEmpty, #available(macOS 14.4, *) { row.subtitle = window.app }
      row.state = state.source == .window(windowId: window.id) ? .on : .off
      menu.addItem(row)
    }
    let poppable = windows.filter { $0.bundleId != nil }
    if !poppable.isEmpty {
      menu.addItem(.separator())
      menu.addItem(NSMenuItem.sectionHeader(title: "Pop Out"))
      for window in poppable {
        menu.addItem(item(window.title.isEmpty ? window.app : "\(window.app) — \(window.title)") { [weak self] in self?.onPopOut?(window) })
      }
    }
    return menu
  }

  private func rebuildSources() {
    source.removeAllItems()
    let menu = source.menu!
    if simulators.isEmpty && phones.isEmpty && !display.available {
      source.addItem(withTitle: T("streaming.source.placeholder"))
    }
    menu.addItem(NSMenuItem.sectionHeader(title: T("streaming.source.groupMac")))
    let desktop = NSMenuItem(title: display.available ? T("streaming.source.desktop") : "\(T("streaming.source.desktop")) · \(T("streaming.source.unavailable"))",
                             action: nil, keyEquivalent: "")
    desktop.representedObject = "display"
    desktop.isEnabled = display.available
    desktop.toolTip = display.reason
    menu.addItem(desktop)
    if !simulators.isEmpty {
      menu.addItem(NSMenuItem.sectionHeader(title: T("streaming.source.groupSimulators")))
      for simulator in simulators {
        let row = NSMenuItem(title: simulator.name, action: nil, keyEquivalent: "")
        let state = switch simulator.state {
        case .booted: ""
        case .booting: " · " + T("streaming.source.booting")
        default: " · " + T("streaming.source.shutdown")
        }
        if #available(macOS 14.4, *) { row.subtitle = simulator.runtime + state }
        row.representedObject = "simulator:" + simulator.udid
        menu.addItem(row)
      }
    }
    if !phones.isEmpty {
      menu.addItem(NSMenuItem.sectionHeader(title: T("streaming.source.groupAndroid")))
      for phone in phones {
        let row = NSMenuItem(title: phone.model, action: nil, keyEquivalent: "")
        row.representedObject = "android:" + phone.serial
        row.isEnabled = phone.state == .device
        if phone.state != .device, #available(macOS 14.4, *) {
          row.subtitle = phone.state == .unauthorized ? T("streaming.source.unauthorized") : T("streaming.source.offline")
        }
        menu.addItem(row)
      }
    }
    source.autoenablesItems = false
    selectCurrent()
  }

  /// Shows what is streamed; a single window shows as the desktop (the window picker has it).
  func selectCurrent() {
    let key: String? = switch state.source {
    case .display, .window: "display"
    case let .simulator(udid)?: "simulator:" + udid
    case let .android(serial)?: "android:" + serial
    case nil: nil
    }
    if let key, let item = source.itemArray.first(where: { ($0.representedObject as? String) == key }) { source.select(item) }
  }

  @objc private func sourcePicked() {
    guard let key = source.selectedItem?.representedObject as? String else { return }
    if key == "display" { onSelect?(.display) }
    if key.hasPrefix("simulator:") { onSelect?(.simulator(udid: String(key.dropFirst(10)))) }
    if key.hasPrefix("android:") { onSelect?(.android(serial: String(key.dropFirst(8)))) }
  }

  private func item(_ title: String, symbol: String? = nil, _ run: @escaping () -> Void) -> NSMenuItem {
    let item = ClosureMenuItem(title: title, run: run)
    if let symbol { item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil) }
    return item
  }
}

/// A menu item that runs a closure.
final class ClosureMenuItem: NSMenuItem {
  private let run: () -> Void
  init(title: String, run: @escaping () -> Void) {
    self.run = run
    super.init(title: title, action: #selector(fire), keyEquivalent: "")
    target = self
  }
  required init(coder: NSCoder) { fatalError() }
  @objc private func fire() { run() }
}
