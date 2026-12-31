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
  private let tabs = NSSegmentedControl(labels: [T("streaming.home.computers"), T("streaming.home.apps"), T("streaming.home.recent")],
                                        trackingMode: .selectOne, target: nil, action: nil)
  private var model: HomeModel?
  private var status: HomeStatus = .connecting
  private var selected: String?
  private var query = ""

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
    tabs.selectedSegment = 0
    tabs.target = self
    tabs.action = #selector(tabChanged)
    let toolbar = NSToolbar(identifier: "home")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    window.toolbar = toolbar
    sidebar.onSelect = { [weak self] id in
      self?.selected = id
      self?.sidebar.select(id)
      if self?.tabs.selectedSegment != 0 { self?.tabs.selectedSegment = 0 }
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
    tabs.selectedSegment = tab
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

  // MARK: -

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
    switch tabs.selectedSegment {
    case 1:
      let page = HomeAppsPage()
      page.onOpenApp = { [actions] in actions.openApp($0.url) }
      page.onOpenDesktop = actions.openDesktop
      page.show(filtered(model.computers))
      return page
    case 2:
      let page = HomeRecentPage()
      page.picture = { [weak self] entry in self?.picture(for: entry) ?? HomeStyle.placeholder(platform: nil) }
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
      if let computer = model.computers.first(where: { $0.device.id == selected }) { stage.show(computer) }
      stage.onOpenDesktop = actions.openDesktop
      stage.onHighPerformance = actions.highPerformance
      stage.onOpenApp = { [actions] in actions.openApp($0.url) }
      stage.onShowAppsFolder = actions.showAppsFolder
      return stage
    }
  }

  private func picture(for entry: RecentEntry) -> NSImage {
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

  @objc private func tabChanged() { render() }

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
      let item = NSToolbarItem(itemIdentifier: identifier)
      item.view = tabs
      item.label = T("streaming.home.computers")
      return item
    case .homeSearch:
      let item = NSSearchToolbarItem(itemIdentifier: identifier)
      item.searchField.placeholderString = T("streaming.home.search")
      item.searchField.target = self
      item.searchField.action = #selector(searchChanged(_:))
      item.preferredWidthForSearchField = 200
      return item
    default: return nil
    }
  }
}

private extension NSToolbarItem.Identifier {
  static let homeTabs = NSToolbarItem.Identifier("home.tabs")
  static let homeSearch = NSToolbarItem.Identifier("home.search")
}
