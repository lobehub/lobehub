import AppKit
import StreamProtocol

/// The viewer's title bar, macOS's own unified toolbar (design board "A 原生统一工具栏"): the source
/// picker before the title, the Mac's name as the title and what is shown and how it is connected as
/// the subtitle; on the right system toolbar items in groups macOS draws as glass capsules — windows
/// (the window picker, fit), media (sound, clipboard, quality), a device's buttons, and info (stats,
/// pin). On, off and limited show as the symbol's filled or plain variant.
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
  var onModifierMode: ((ModifierMode) -> Void)?
  var onRdpScale: ((RdpScale) -> Void)?
  var onPopOut: ((WindowEntry) -> Void)?
  var onPin: ((Bool) -> Void)?

  /// The window whose subtitle says what is shown and how it is connected.
  weak var window: NSWindow? {
    didSet {
      // The toolbar draws the title itself (WindowTitleView); macOS's stays for the Window menu.
      window?.titleVisibility = .hidden
      updateSubtitle()
    }
  }
  private(set) var state = ViewerToolbarState()
  private let deviceName: String
  private var shownTitle: String
  private var windows: [WindowEntry] = []
  private var windowsListed = false
  private var simulators: [SimulatorEntry] = []
  private var phones: [AndroidEntry] = []
  private var display = ControlMessage.Sources.Display(available: true)
  /// The publisher's platform: the desktop's heading says Mac or PC.
  private var platform: String?
  private let titleView = WindowTitleView()
  private(set) var pinned = false
  private var items: [NSToolbarItem.Identifier: NSToolbarItem] = [:]

  enum Group: String, CaseIterable {
    case view, media, device, info

    static func of(_ action: ViewerToolbarState.Action) -> Group {
      switch action {
      case .fit, .layers, .rdp, .rdpScale: .view
      case .sound, .clipboard, .keyboard, .quality: .media
      case .back, .home, .recents, .deviceFrame, .fold, .deviceButtons: .device
      case .stats: .info
      }
    }
  }

  private static let navigationId = NSToolbarItem.Identifier("navigation")
  private static let sourceId = NSToolbarItem.Identifier("source")
  /// The title (WindowTitleView): the remote computer's logo and name, then what is shown and how it
  /// is connected; an item of its own after the capsule.
  private static let titleId = NSToolbarItem.Identifier("title")
  private static let windowsId = NSToolbarItem.Identifier("windows")
  private static let statsId = NSToolbarItem.Identifier("stats")
  private static let pinId = NSToolbarItem.Identifier("pin")
  private static func id(_ action: ViewerToolbarState.Action) -> NSToolbarItem.Identifier { .init("action.\(action)") }

  /// The subtitle: what is shown when it is not the whole Mac, then how it is connected.
  static func subtitle(shown: String, deviceName: String, connection: String) -> String {
    shown.isEmpty || shown == deviceName ? connection : "\(shown) · \(connection)"
  }

  /// The toolbar's items for `state`, in order: the groups apart, each item of one group together.
  /// What is shown, then which window of it: one capsule before the title.
  static func navigation(for state: ViewerToolbarState) -> [NSToolbarItem.Identifier] {
    [sourceId] + (state.windowPicker != .hidden ? [windowsId] : [])
  }

  /// The source picker is left out where it would offer only the desktop: a PC streams neither
  /// single windows nor Simulators.
  static func picksSources(windows: Bool?, otherSources: Bool) -> Bool { windows != false || otherSources }

  static func identifiers(for state: ViewerToolbarState, picker: Bool = true) -> [NSToolbarItem.Identifier] {
    var ids: [NSToolbarItem.Identifier] = (picker ? [navigationId] : []) + [titleId, .flexibleSpace]
    for group in Group.allCases {
      var members = state.items.filter { Group.of($0.action) == group && $0.action != .stats }.map { id($0.action) }
      if group == .info { members = [statsId, pinId] }
      guard !members.isEmpty else { continue }
      if ids.last != .flexibleSpace { ids.append(.space) }
      ids += members
    }
    return ids
  }

  init(deviceName: String) {
    self.deviceName = deviceName
    shownTitle = deviceName
    super.init()
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    toolbar.allowsUserCustomization = false
    windowsMenu.identifier = .init("windows")
    windowsMenu.delegate = self
    rebuildSources()
    apply(state)
  }

  func toolbarDefaultItemIdentifiers(_: NSToolbar) -> [NSToolbarItem.Identifier] { Self.identifiers(for: state, picker: picker) }

  private var picker: Bool { Self.picksSources(windows: state.sources.windows, otherSources: !simulators.isEmpty || !phones.isEmpty) }

  func toolbarAllowedItemIdentifiers(_: NSToolbar) -> [NSToolbarItem.Identifier] {
    var all: [NSToolbarItem.Identifier] = [Self.navigationId, Self.titleId, Self.sourceId, Self.windowsId, Self.statsId, Self.pinId, .flexibleSpace, .space]
    all += [ViewerToolbarState.Action.fit, .layers, .rdp, .rdpScale, .sound, .clipboard, .keyboard, .quality, .back, .home, .recents, .deviceFrame, .fold, .deviceButtons].map(Self.id)
    return all
  }

  func toolbar(_: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar _: Bool) -> NSToolbarItem? {
    if let existing = items[id] { return existing }
    let item: NSToolbarItem
    switch id {
    case Self.navigationId:
      // One capsule, as Finder's view switcher: what is shown, then which window of it, each opening
      // its menu on a click.
      navigation.segmentStyle = .automatic
      navigation.trackingMode = .momentary
      navigation.target = self
      navigation.action = #selector(navigationPressed(_:))
      let group = NSToolbarItem(itemIdentifier: id)
      group.view = navigation
      group.isNavigational = true
      group.label = T("streaming.source.placeholder")
      items[id] = group
      setNavigation(state)
      return group
    case Self.titleId:
      let title = NSToolbarItem(itemIdentifier: id)
      title.view = titleView
      title.isNavigational = true
      title.isBordered = false
      items[id] = title
      return title
    case Self.sourceId:
      let menu = NSMenuToolbarItem(itemIdentifier: id)
      menu.menu = sourceMenu
      menu.showsIndicator = true
      // Before the title, as Safari's back and forward are.
      menu.isNavigational = true
      item = menu
    case Self.windowsId:
      let windows = menuItem(id, kind: "windows", image: ToolbarGlyphs.image(.window, on: false), label: T("streaming.window.title"), menu: windowsMenu)
      item = windows
    case Self.statsId, Self.pinId:
      item = NSToolbarItem(itemIdentifier: id)
      item.target = self
      item.action = #selector(infoPressed(_:))
    default:
      guard let action = Self.action(of: id) else { return nil }
      switch action {
      case .clipboard: item = menuItem(id, kind: "clipboard", image: ToolbarGlyphs.image(.clipboard, on: false), label: T("streaming.clipboard.title"))
      case .quality: item = menuItem(id, kind: "quality", image: ToolbarGlyphs.image(.quality, on: false), label: T("streaming.quality.title"))
      case .deviceButtons: item = menuItem(id, kind: "deviceButtons", image: symbol("iphone"), label: T("streaming.keys.title"))
      case .keyboard: item = menuItem(id, kind: "keyboard", image: ToolbarGlyphs.image(.keyboard, on: false), label: T("streaming.keyboard.title"))
      case .rdpScale: item = menuItem(id, kind: "rdpScale", image: ToolbarGlyphs.image(.scaleSharp, on: false), label: T("streaming.rdp.scale"))
      default:
        item = NSToolbarItem(itemIdentifier: id)
        item.target = self
        item.action = #selector(actionPressed(_:))
      }
    }
    item.isBordered = true
    item.autovalidates = false
    items[id] = item
    decorate(id)
    return item
  }

  private func menuItem(_ id: NSToolbarItem.Identifier, kind: String, image: NSImage, label: String, menu: NSMenu = NSMenu()) -> NSToolbarItem {
    let item = NSMenuToolbarItem(itemIdentifier: id)
    menu.identifier = .init(kind)
    menu.delegate = self
    item.menu = menu
    item.showsIndicator = false
    item.image = image
    item.label = label
    item.toolTip = label
    return item
  }

  private static func action(of id: NSToolbarItem.Identifier) -> ViewerToolbarState.Action? {
    [ViewerToolbarState.Action.fit, .layers, .rdp, .rdpScale, .sound, .clipboard, .keyboard, .quality, .back, .home, .recents, .deviceFrame, .fold, .deviceButtons]
      .first { Self.id($0) == id }
  }

  private func symbol(_ name: String) -> NSImage {
    NSImage(systemSymbolName: name, accessibilityDescription: nil) ?? NSImage()
  }

  /// The narrowest the title bar can be with every item shown, and room for the title.
  var minimumWidth: CGFloat {
    let ids = Self.identifiers(for: state)
    return 80 + 120 + 160 + CGFloat(ids.filter { $0 != .space && $0 != .flexibleSpace && $0 != Self.sourceId }.count) * 36
      + CGFloat(ids.filter { $0 == .space }.count) * 14 + 36
  }

  // MARK: - State

  func apply(_ next: ViewerToolbarState) {
    let moved = next.source != state.source
    // The window list is there before anyone opens it; opening it asks again for what changed since.
    let listNow = next.connection == .connected && state.connection != .connected && next.windowPicker != .hidden
    state = next
    if moved { selectCurrent() }
    let wanted = Self.identifiers(for: next, picker: picker)
    if toolbar.items.map(\.itemIdentifier) != wanted {
      while !toolbar.items.isEmpty { toolbar.removeItem(at: toolbar.items.count - 1) }
      for (index, id) in wanted.enumerated() { toolbar.insertItem(withItemIdentifier: id, at: index) }
    }
    setNavigation(next)
    for id in items.keys { decorate(id) }
    updateSubtitle()
    if listNow { onListWindows?() }
  }

  /// The source picker and the window list as segments of one control.
  private let navigation = NSSegmentedControl()
  private var sourceTitle = ""
  private static let windowSegmentWidth: CGFloat = 34

  private func setNavigation(_ state: ViewerToolbarState) {
    let members = Self.navigation(for: state)
    navigation.segmentCount = members.count
    navigation.setImage(Self.titleImage(sourceTitle), forSegment: 0)
    navigation.setToolTip(T("streaming.source.placeholder"), forSegment: 0)
    navigation.setEnabled(state.connection != .ended && (!simulators.isEmpty || !phones.isEmpty || display.available), forSegment: 0)
    if members.count > 1 {
      navigation.setImage(ToolbarGlyphs.image(.window, on: false), forSegment: 1)
      navigation.setToolTip(T("streaming.window.title"), forSegment: 1)
      navigation.setEnabled(state.live, forSegment: 1)
    }
    navigation.setWidth(0, forSegment: 0)
    if members.count > 1 { navigation.setWidth(Self.windowSegmentWidth, forSegment: 1) }
    navigation.sizeToFit()
  }

  /// The source's name with the system's pull-down chevron after it, as one template image.
  private static func titleImage(_ title: String) -> NSImage {
    let text = NSAttributedString(string: title, attributes: [.font: NSFont.systemFont(ofSize: NSFont.systemFontSize, weight: .medium)])
    let chevron = NSImage(systemSymbolName: "chevron.down", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 9, weight: .semibold)) ?? NSImage()
    let textSize = text.size()
    let size = NSSize(width: ceil(textSize.width) + 5 + chevron.size.width, height: max(ceil(textSize.height), chevron.size.height))
    let image = NSImage(size: size, flipped: false) { _ in
      text.draw(at: NSPoint(x: 0, y: (size.height - textSize.height) / 2))
      chevron.draw(in: NSRect(x: size.width - chevron.size.width, y: (size.height - chevron.size.height) / 2,
                              width: chevron.size.width, height: chevron.size.height))
      return true
    }
    image.isTemplate = true
    image.accessibilityDescription = title
    return image
  }

  @objc private func navigationPressed(_ sender: NSSegmentedControl) {
    let segment = sender.selectedSegment
    guard segment >= 0 else { return }
    let menu = segment == 0 ? sourceMenu : windowsMenu
    if menu === windowsMenu { menuNeedsUpdate(menu) }
    // Under the segment, left-aligned with it, as a pull-down's menu.
    let x = segment == 0 ? 0 : sender.bounds.width - Self.windowSegmentWidth
    menu.popUp(positioning: nil, at: NSPoint(x: x, y: sender.bounds.maxY + 6), in: sender)
  }

  func show(title text: String) {
    shownTitle = text
    updateSubtitle()
  }

  private func updateSubtitle() {
    let subtitle = Self.subtitle(shown: shownTitle, deviceName: deviceName,
                                 connection: T("streaming.connection.\(state.connection.rawValue)"))
    window?.subtitle = subtitle
    titleView.show(title: window?.title ?? deviceName, subtitle: subtitle)
  }

  func show(windows next: [WindowEntry]) {
    windows = next
    windowsListed = true
    // Open, or opened before: shows the list now rather than on the next open.
    if !windowsMenu.items.isEmpty { fill(windowsMenu, with: windowMenu()) }
  }

  private func fill(_ menu: NSMenu, with fresh: NSMenu) {
    let moved = fresh.items
    fresh.removeAllItems()
    // A toolbar pull-down takes its menu's first item as its title and never shows it; the window
    // list pops up from its segment and shows them all.
    menu.items = (menu === windowsMenu ? [] : [NSMenuItem(title: "", action: nil, keyEquivalent: "")]) + moved
  }

  func show(sources next: ControlMessage.Sources) {
    display = next.display
    platform = next.platform
    titleView.show(platform: next.platform, known: true)
    simulators = next.simulators
    phones = next.android ?? []
    rebuildSources()
    apply(state)
  }

  // MARK: - Items

  /// Symbol, label and state per item: the symbol's variant for on and off, a badge for limited.
  private func decorate(_ id: NSToolbarItem.Identifier) {
    guard let item = items[id] else { return }
    if id == Self.windowsId {
      item.isEnabled = state.live
      return
    }
    if id == Self.statsId {
      let tip = T(state.statsShown ? "streaming.stats.hide" : "streaming.stats.show")
      item.image = ToolbarGlyphs.image(.stats, on: state.statsShown)
      item.label = tip
      item.toolTip = tip
      return
    }
    if id == Self.pinId {
      item.image = ToolbarGlyphs.image(.pin, on: pinned)
      item.label = T(pinned ? "streaming.menu.unpin" : "streaming.menu.pin")
      item.toolTip = item.label
      return
    }
    guard let action = Self.action(of: id), let entry = state.item(action) else { return }
    item.isEnabled = entry.enabled
    func set(_ name: String, _ tip: String) { set(symbol(name), tip) }
    func set(_ image: NSImage, _ tip: String) {
      item.image = image
      item.label = tip
      item.toolTip = tip
    }
    switch action {
    // Our own glyphs (ToolbarGlyphs); a device's buttons keep the system's symbols.
    case .fit: set(ToolbarGlyphs.image(.fit, on: false), T("streaming.fitWindow"))
    case .layers: set(ToolbarGlyphs.image(.layers, on: entry.active), T("streaming.window.layers"))
    case .rdp: set(ToolbarGlyphs.image(.rdp, on: entry.active), T(entry.active ? "streaming.rdp.leave" : "streaming.rdp.mode"))
    case .rdpScale: set(ToolbarGlyphs.image(state.rdpSharp ? .scaleSharp : .scaleFast, on: false), T("streaming.rdp.scale"))
    case .sound: set(ToolbarGlyphs.image(state.sound ? .soundOn : .soundOff, on: false), T(state.sound ? "streaming.sound.on" : "streaming.sound.off"))
    case .clipboard: set(ToolbarGlyphs.image(entry.active ? .clipboardSync : .clipboard, on: entry.active), T("streaming.clipboard.title"))
    case .back: set("arrow.left", T("streaming.keys.back"))
    case .home: set("house", T("streaming.keys.home"))
    case .recents: set("square.3.layers.3d", T("streaming.keys.appSwitch"))
    case .deviceFrame: set(state.bodyShown ? "iphone.gen3" : "iphone.gen3.slash", T(state.bodyShown ? "streaming.body.hide" : "streaming.body.show"))
    case .fold:
      set(state.unfolded ? "rectangle.portrait" : "rectangle.split.2x1", T(state.unfolded ? "streaming.fold.close" : "streaming.fold.open"))
    case .deviceButtons: set("iphone", T("streaming.keys.title"))
    case .keyboard: set(ToolbarGlyphs.image(.keyboard, on: false), T("streaming.keyboard.title"))
    case .quality:
      set(ToolbarGlyphs.image(entry.active ? .qualityLimited : .quality, on: entry.active),
          state.qualityOutdated ? T("streaming.quality.outdated", ["name": deviceName]) : T("streaming.quality.title"))
    case .stats: break
    }
  }

  @objc private func actionPressed(_ sender: NSToolbarItem) {
    guard let action = Self.action(of: sender.itemIdentifier) else { return }
    switch action {
    case .back: onDeviceButton?(.back)
    case .home: onDeviceButton?(.home)
    case .recents: onDeviceButton?(.appSwitch)
    default: onAction?(action)
    }
  }

  @objc private func infoPressed(_ sender: NSToolbarItem) {
    if sender.itemIdentifier == Self.statsId { onAction?(.stats) }
    if sender.itemIdentifier == Self.pinId { togglePin() }
  }

  /// Pin on top, or unpin (the toolbar's button and the Window menu).
  func togglePin() {
    pinned.toggle()
    onPin?(pinned)
    decorate(Self.pinId)
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    if menu === windowsMenu { onListWindows?() }
    let fresh: NSMenu? = switch menu.identifier?.rawValue {
    case "windows": windowMenu()
    case "clipboard": clipboardMenu()
    case "quality": qualityMenu()
    case "deviceButtons": deviceButtonsMenu()
    case "keyboard": keyboardMenu()
    case "rdpScale": rdpScaleMenu()
    default: nil
    }
    guard let fresh else { return }
    fill(menu, with: fresh)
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

  /// A toolbar item now in the bar, for a popover to point at (NetworkHint).
  func item(for action: ViewerToolbarState.Action) -> NSToolbarItem? {
    toolbar.items.first { $0.itemIdentifier == Self.id(action) }
  }

  /// The Picture Quality menu on its own, popped up from a weak-network hint.
  func standaloneQualityMenu() -> NSMenu { qualityMenu() }

  private func windowMenu() -> NSMenu {
    let menu = NSMenu()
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


  private let sourceMenu = NSMenu()
  /// The window list's menu, kept so a list that arrives while it is open fills it in place.
  let windowsMenu = NSMenu()

  private func rebuildSources() {
    let menu = sourceMenu
    menu.removeAllItems()
    menu.autoenablesItems = false
    menu.addItem(NSMenuItem.sectionHeader(title: T(platform == "win32" ? "streaming.source.groupPc" : "streaming.source.groupMac")))
    let desktop = item(display.available ? T("streaming.source.desktop") : "\(T("streaming.source.desktop")) · \(T("streaming.source.unavailable"))") {
      [weak self] in self?.onSelect?(.display)
    }
    desktop.representedObject = "display"
    desktop.isEnabled = display.available
    desktop.toolTip = display.reason
    menu.addItem(desktop)
    if !simulators.isEmpty {
      menu.addItem(NSMenuItem.sectionHeader(title: T("streaming.source.groupSimulators")))
      for simulator in simulators {
        let row = item(simulator.name) { [weak self] in self?.onSelect?(.simulator(udid: simulator.udid)) }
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
        let row = item(phone.model) { [weak self] in self?.onSelect?(.android(serial: phone.serial)) }
        row.representedObject = "android:" + phone.serial
        row.isEnabled = phone.state == .device
        if phone.state != .device, #available(macOS 14.4, *) {
          row.subtitle = phone.state == .unauthorized ? T("streaming.source.unauthorized") : T("streaming.source.offline")
        }
        menu.addItem(row)
      }
    }
    selectCurrent()
  }

  /// Shows what is streamed as the picker's title and tick; a single window shows as the desktop
  /// (the window picker has it).
  func selectCurrent() {
    let key: String? = switch state.source {
    case .display, .window: "display"
    case let .simulator(udid)?: "simulator:" + udid
    case let .android(serial)?: "android:" + serial
    case nil: nil
    }
    var title = simulators.isEmpty && phones.isEmpty && !display.available ? T("streaming.source.placeholder") : T("streaming.source.desktop")
    for row in sourceMenu.items {
      let chosen = key != nil && (row.representedObject as? String) == key
      row.state = chosen ? .on : .off
      if chosen { title = row.title.components(separatedBy: " · ").first ?? row.title }
    }
    sourceTitle = title
    setNavigation(state)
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
