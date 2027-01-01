import AppKit
import StreamLink

/// What the home page asks of the app around it.
public struct HomeActions {
  public var openDesktop: (HomeDevice) -> Void
  public var highPerformance: (HomeDevice) -> Void
  public var openApp: (URL) -> Void
  public var openLobeHub: () -> Void
  public var showAppsFolder: () -> Void
  /// Read the computers again (after "Couldn't load").
  public var retry: () -> Void
  /// Pair this device with a computer (the banner's Pair…, the sheet's Try Again); cancel that pairing.
  public var pair: (HomeDevice) -> Void = { _ in }
  public var cancelPair: (String) -> Void = { _ in }

  public init(openDesktop: @escaping (HomeDevice) -> Void, highPerformance: @escaping (HomeDevice) -> Void, openApp: @escaping (URL) -> Void,
              openLobeHub: @escaping () -> Void, showAppsFolder: @escaping () -> Void, retry: @escaping () -> Void) {
    self.openDesktop = openDesktop; self.highPerformance = highPerformance; self.openApp = openApp
    self.openLobeHub = openLobeHub; self.showAppsFolder = showAppsFolder; self.retry = retry
  }
}

/// How the home page stands with LobeHub: talking to its helper, waiting for it, unable to find
/// it, or told the list could not be read.
public enum HomeStatus: Equatable, Sendable { case live, connecting, noHost, unavailable }

/// LobeHub Remote's home window (design "LobeHub Remote 首页"): the system sidebar of computers, a
/// toolbar with Computers / Apps / Recent and a search field, and the page the tab picks.
public final class HomeWindow: NSObject, NSToolbarDelegate, NSWindowDelegate {
  public let window: NSWindow
  private let actions: HomeActions
  private let split = NSSplitViewController()
  private let sidebar = HomeSidebar()
  private let content = NSViewController()
  /// Computers, Apps, Recent: the toolbar's own segmented group, so it is one capsule, not one in another.
  private var tabGroup: NSToolbarItemGroup?
  private var selectedTab = 0 {
    didSet { if tabGroup?.selectedIndex != selectedTab { tabGroup?.selectedIndex = selectedTab } }
  }
  private var model: HomeModel?
  private var status: HomeStatus = .connecting
  private var selected: String?
  private var query = ""
  private var pairSheet: HomePairSheet?
  private weak var stage: HomeStage?
  private static let pairDismissedKey = "LHPairBannerDismissed"

  public init(actions: HomeActions) {
    self.actions = actions
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 760),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    super.init()
    window.title = "LobeHub Remote"
    window.titleVisibility = .hidden
    window.toolbarStyle = .unified
    window.minSize = NSSize(width: 900, height: 620)
    window.setFrameAutosaveName("LobeHubRemoteHome")
    window.delegate = self
    content.view = NSView()
    let side = NSSplitViewItem(sidebarWithViewController: sidebar)
    side.minimumThickness = 220
    side.maximumThickness = 300
    side.canCollapse = false
    split.addSplitViewItem(side)
    let main = NSSplitViewItem(viewController: content)
    main.titlebarSeparatorStyle = .none
    split.addSplitViewItem(main)
    window.contentViewController = split
    let toolbar = NSToolbar(identifier: "home")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    window.toolbar = toolbar
    window.titlebarSeparatorStyle = .none
    sidebar.onSelect = { [weak self] id in
      self?.selected = id
      self?.sidebar.select(id)
      if self?.selectedTab != 0 { self?.selectedTab = 0 }
      self?.render()
    }
    sidebar.onAddComputer = { [weak self] in self?.showAddComputer() }
    if window.frame.origin == .zero { window.center() }
  }

  public func show() {
    window.makeKeyAndOrderFront(nil)
  }

  /// Computers, Apps or Recent (0, 1, 2).
  public func select(tab: Int) {
    selectedTab = tab
    render()
  }

  public func setStatus(_ next: HomeStatus) {
    guard next != status else { return }
    status = next
    render()
  }

  public func update(_ next: HomeModel) {
    guard next != model else { return }
    model = next
    if selected == nil || !next.computers.contains(where: { $0.device.id == selected }) { selected = next.defaultSelection }
    sidebar.show(filtered(next.computers), selected: selected)
    render()
  }

  /// How a pairing of this device goes: the open pair sheet follows it.
  public func showPairState(_ state: HomePairState) {
    pairSheet?.update(state)
  }

  /// Opens the pair sheet for `device` and asks LobeHub to pair with it.
  func startPair(_ device: HomeDevice) {
    pairSheet?.close()
    let sheet = HomePairSheet(device: device)
    sheet.onCancel = { [actions] sessionId in if let sessionId { actions.cancelPair(sessionId) } }
    sheet.onOpenDesktop = actions.openDesktop
    sheet.onTryAgain = { [actions] in actions.pair($0) }
    sheet.onClose = { [weak self, weak sheet] in if self?.pairSheet === sheet { self?.pairSheet = nil } }
    pairSheet = sheet
    sheet.present(over: window)
    actions.pair(device)
  }

  #if LOBEHUB_TEST_HOOKS
  /// Screenshots: the pair sheet of `deviceId` at `state`, without LobeHub.
  public func previewPair(_ state: HomePairState) {
    guard let device = model?.computers.first(where: { $0.device.id == state.deviceId })?.device else { return }
    let sheet = HomePairSheet(device: device)
    pairSheet = sheet
    sheet.present(over: window)
    sheet.update(state)
  }
  #endif

  public func windowDidResize(_ notification: Notification) { alignStage() }

  // MARK: -

  /// The stage starts where the toolbar's tabs do and ends where its search field ends.
  private func alignStage() {
    guard let stage, let tabs = tabsView(), let search = window.toolbar?.items.first(where: { $0.itemIdentifier == .homeSearch }) as? NSSearchToolbarItem,
          search.searchField.window != nil else { return }
    content.view.layoutSubtreeIfNeeded()
    let leading = tabs.convert(tabs.bounds, to: content.view).minX
    let trailing = content.view.bounds.maxX - search.searchField.convert(search.searchField.bounds, to: content.view).maxX
    guard leading > 0, trailing >= 0 else { return }
    stage.insets = (leading, max(trailing, 8))
  }

  /// The toolbar's segmented control the tab group draws.
  private func tabsView() -> NSView? {
    if let view = tabGroup?.view, view.window != nil { return view }
    func find(_ view: NSView) -> NSSegmentedControl? {
      if let control = view as? NSSegmentedControl, control.segmentCount == 3 { return control }
      for sub in view.subviews { if let found = find(sub) { return found } }
      return nil
    }
    return window.contentView?.superview.flatMap(find)
  }

  private static var dismissedPairs: Set<String> {
    get { Set(UserDefaults.standard.stringArray(forKey: pairDismissedKey) ?? []) }
    set { UserDefaults.standard.set(Array(newValue), forKey: pairDismissedKey) }
  }

  private func filtered(_ computers: [HomeComputer]) -> [HomeComputer] {
    guard !query.isEmpty else { return computers }
    return computers.compactMap { computer in
      if computer.device.name.localizedCaseInsensitiveContains(query) { return computer }
      var only = computer
      only.apps = computer.apps.filter { $0.name.localizedCaseInsensitiveContains(query) }
      return only.apps.isEmpty ? nil : only
    }
  }

  private func render() {
    let page: NSView
    switch (model?.state, status) {
    case (_, .noHost):
      let empty = HomeEmptyPage(symbol: "power", title: T("streaming.home.noHostTitle"), note: T("streaming.home.noHostNote"),
                                action: T("streaming.home.openLobeHub"))
      empty.onAction = actions.openLobeHub
      page = empty
    case (_, .connecting):
      page = HomeEmptyPage(symbol: "desktopcomputer", title: T("streaming.home.computers"), note: T("streaming.home.connecting"), action: nil)
    case (let state, .unavailable) where state != .ready:
      let empty = HomeEmptyPage(symbol: "wifi.exclamationmark", title: T("streaming.home.computers"), note: T("streaming.home.unavailable"),
                                action: T("streaming.home.tryAgain"))
      empty.onAction = actions.retry
      page = empty
    case (nil, _), (.loading?, _):
      page = HomeEmptyPage(symbol: "desktopcomputer", title: T("streaming.home.computers"), note: T("streaming.home.loading"), action: nil)
    case (.signedOut?, _):
      let empty = HomeEmptyPage(symbol: "person", title: T("streaming.home.signedOutTitle"), note: T("streaming.home.signedOutNote"),
                                action: T("streaming.home.openLobeHub"))
      empty.onAction = actions.openLobeHub
      page = empty
    case (.empty?, _):
      page = HomeEmptyPage(symbol: "macbook.and.iphone", title: T("streaming.home.emptyTitle"), note: T("streaming.home.addComputerNote"), action: nil)
    case (.ready?, _):
      page = tabPage()
    }
    page.translatesAutoresizingMaskIntoConstraints = false
    content.view.subviews.forEach { $0.removeFromSuperview() }
    content.view.addSubview(page)
    NSLayoutConstraint.activate([
      page.topAnchor.constraint(equalTo: content.view.topAnchor), page.bottomAnchor.constraint(equalTo: content.view.bottomAnchor),
      page.leadingAnchor.constraint(equalTo: content.view.leadingAnchor), page.trailingAnchor.constraint(equalTo: content.view.trailingAnchor),
    ])
  }

  private func tabPage() -> NSView {
    guard let model else { return NSView() }
    switch selectedTab {
    case 1:
      let page = HomeAppsPage()
      page.onOpenApp = { [actions] in actions.openApp($0.url) }
      page.onOpenDesktop = actions.openDesktop
      page.show(filtered(model.computers))
      return page
    case 2:
      let page = HomeRecentPage()
      page.picture = { [weak self] entry in self?.picture(for: entry) }
      page.onOpen = { [weak self] in self?.openRecent($0) }
      let sections = query.isEmpty ? model.recentSections : model.recentSections.compactMap { section in
        var only = section
        only.rows = section.rows.filter { ($0.entry.appName ?? $0.entry.name).localizedCaseInsensitiveContains(query) || $0.entry.name.localizedCaseInsensitiveContains(query) }
        return only.rows.isEmpty ? nil : only
      }
      page.show(sections)
      return page
    default:
      let stage = HomeStage()
      stage.pairDismissed = { Self.dismissedPairs.contains($0) }
      stage.onOpenDesktop = actions.openDesktop
      stage.onHighPerformance = actions.highPerformance
      stage.onOpenApp = { [actions] in actions.openApp($0.url) }
      stage.onShowAppsFolder = actions.showAppsFolder
      stage.onPair = { [weak self] in self?.startPair($0) }
      stage.onDismissPair = { Self.dismissedPairs.insert($0) }
      if let computer = model.computers.first(where: { $0.device.id == selected }) { stage.show(computer) }
      self.stage = stage
      DispatchQueue.main.async { [weak self] in self?.alignStage() }
      return stage
    }
  }

  private func picture(for entry: RecentEntry) -> NSImage? {
    let computer = model?.computers.first { $0.device.id == entry.deviceId }
    if let bundleId = entry.bundleId, let app = computer?.apps.first(where: { $0.bundleId == bundleId }) {
      return NSWorkspace.shared.icon(forFile: app.url.path)
    }
    return HomeStyle.picture(computer?.thumbnail ?? RemoteHistory.shared.thumbnailURL(deviceId: entry.deviceId),
                             platform: computer?.device.platform)
  }

  private func openRecent(_ entry: RecentEntry) {
    guard let computer = model?.computers.first(where: { $0.device.id == entry.deviceId }) else { return }
    if let bundleId = entry.bundleId {
      if let app = computer.apps.first(where: { $0.bundleId == bundleId }) { actions.openApp(app.url) }
    } else if entry.highPerformance {
      actions.highPerformance(computer.device)
    } else {
      actions.openDesktop(computer.device)
    }
  }

  private func showAddComputer() {
    let sheet = HomeAddComputerSheet()
    sheet.present(over: window)
  }

  @objc private func tabChanged() {
    selectedTab = tabGroup?.selectedIndex ?? 0
    render()
  }

  @objc private func searchChanged(_ sender: NSSearchField) {
    query = sender.stringValue.trimmingCharacters(in: .whitespaces)
    if let model { sidebar.show(filtered(model.computers), selected: selected) }
    render()
  }

  // MARK: - NSToolbarDelegate

  public func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    // The tabs start where the content does, right of the sidebar.
    [.sidebarTrackingSeparator, .homeTabs, .flexibleSpace, .homeSearch]
  }

  public func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    toolbarDefaultItemIdentifiers(toolbar)
  }

  public func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier,
                      willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
    switch identifier {
    case .homeTabs:
      let titles = [T("streaming.home.computers"), T("streaming.home.apps"), T("streaming.home.recent")]
      let group = NSToolbarItemGroup(itemIdentifier: identifier, titles: titles, selectionMode: .selectOne, labels: titles,
                                     target: self, action: #selector(tabChanged))
      group.selectedIndex = selectedTab
      tabGroup = group
      return group
    case .homeSearch:
      let item = NSSearchToolbarItem(itemIdentifier: identifier)
      item.searchField.placeholderString = T("streaming.home.search")
      item.searchField.target = self
      item.searchField.action = #selector(searchChanged(_:))
      item.preferredWidthForSearchField = 220
      item.searchField.widthAnchor.constraint(lessThanOrEqualToConstant: 240).isActive = true
      return item
    default: return nil
    }
  }
}

private extension NSToolbarItem.Identifier {
  static let homeTabs = NSToolbarItem.Identifier("home.tabs")
  static let homeSearch = NSToolbarItem.Identifier("home.search")
}
