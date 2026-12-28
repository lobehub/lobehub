import AppKit
import StreamProtocol

/// A proxy app's menu bar (design "代理 app"): the remote app's menus as its own. The first is the
/// app's menu, where Quit, Hide and Hide Others act here (Quit quits the remote app too); any other
/// item picked is pressed on the other Mac. Opening a menu asks for the items' state again; what
/// comes back while it is open updates it in place.
final class RemoteMenuBar: NSObject, NSMenuDelegate {
  typealias Item = ControlMessage.MenuItem
  var onRefresh: (() -> Void)?
  var onPress: ((_ path: [Int], _ title: String) -> Void)?
  var onQuit: (() -> Void)?
  private let appName: String
  private var openMenus = 0
  private var waiting: [Item]?
  private(set) var current: NSMenu?

  init(appName: String) { self.appName = appName }

  func show(_ menus: [Item]) {
    if openMenus > 0, let current {
      if !Self.update(current, with: menus, skipFirst: true) { waiting = menus }
      return
    }
    let bar = menu(for: menus)
    current = bar
    NSApp.mainMenu = bar
  }

  /// The menu bar for `menus` (the remote app's, its own menu first).
  func menu(for menus: [Item]) -> NSMenu {
    let bar = NSMenu()
    let appItem = NSMenuItem()
    let appMenu = NSMenu(title: appName)
    appMenu.autoenablesItems = false
    appMenu.delegate = self
    let own = menus.first?.items ?? []
    for (index, item) in own.enumerated() { appMenu.addItem(appMenuItem(item, path: [0, index])) }
    if !own.contains(where: Self.isQuit) {
      let quit = NSMenuItem(title: String(localized: "Quit \(appName)"), action: #selector(quitPressed), keyEquivalent: "q")
      quit.target = self
      appMenu.addItem(quit)
    }
    appItem.submenu = appMenu
    bar.addItem(appItem)
    for (index, menu) in menus.enumerated().dropFirst() {
      let top = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
      top.submenu = submenu(menu.title, menu.items ?? [], path: [index])
      bar.addItem(top)
    }
    return bar
  }

  private static func isQuit(_ item: Item) -> Bool { item.key == "q" && item.modifiers == [.command] }

  private func appMenuItem(_ item: Item, path: [Int]) -> NSMenuItem {
    let made = make(item, path: path)
    if Self.isQuit(item) {
      made.action = #selector(quitPressed)
    } else if item.key == "h", item.modifiers == [.command] {
      made.action = #selector(NSApplication.hide(_:))
      made.target = NSApp
    } else if item.key == "h", item.modifiers == [.command, .option] {
      made.action = #selector(NSApplication.hideOtherApplications(_:))
      made.target = NSApp
    }
    return made
  }

  private func submenu(_ title: String, _ items: [Item], path: [Int]) -> NSMenu {
    let menu = NSMenu(title: title)
    menu.autoenablesItems = false
    menu.delegate = self
    for (index, item) in items.enumerated() { menu.addItem(make(item, path: path + [index])) }
    return menu
  }

  private func make(_ item: Item, path: [Int]) -> NSMenuItem {
    if item.separator == true { return .separator() }
    let made = NSMenuItem(title: item.title, action: item.items == nil ? #selector(pressed(_:)) : nil, keyEquivalent: item.key ?? "")
    made.keyEquivalentModifierMask = Self.mask(item.modifiers ?? [])
    made.target = self
    made.isEnabled = item.enabled
    made.state = item.checked == true ? .on : .off
    made.representedObject = path
    if let children = item.items { made.submenu = submenu(item.title, children, path: path) }
    return made
  }

  static func mask(_ modifiers: [Item.Modifier]) -> NSEvent.ModifierFlags {
    modifiers.reduce(into: []) { mask, modifier in
      switch modifier {
      case .command: mask.insert(.command)
      case .shift: mask.insert(.shift)
      case .option: mask.insert(.option)
      case .control: mask.insert(.control)
      }
    }
  }

  /// Puts the new state on the menus as they are; false when they no longer match (items came or went).
  static func update(_ menu: NSMenu, with items: [Item], skipFirst: Bool = false) -> Bool {
    let menuItems = skipFirst ? Array(menu.items.dropFirst()) : menu.items
    let fresh = skipFirst ? Array(items.dropFirst()) : items
    guard menuItems.count == fresh.count else { return false }
    for (shown, item) in zip(menuItems, fresh) {
      guard shown.isSeparatorItem == (item.separator == true) else { return false }
      if shown.isSeparatorItem { continue }
      if !skipFirst {
        shown.title = item.title
        shown.isEnabled = item.enabled
        shown.state = item.checked == true ? .on : .off
      }
      if let submenu = shown.submenu, !update(submenu, with: item.items ?? []) { return false }
    }
    return true
  }

  @objc private func pressed(_ sender: NSMenuItem) {
    guard let path = sender.representedObject as? [Int] else { return }
    onPress?(path, sender.title)
  }

  @objc private func quitPressed() { onQuit?() }

  func menuWillOpen(_ menu: NSMenu) {
    openMenus += 1
    if openMenus == 1 { onRefresh?() }
  }

  func menuDidClose(_ menu: NSMenu) {
    openMenus = max(0, openMenus - 1)
    if openMenus == 0, let waiting {
      self.waiting = nil
      show(waiting)
    }
  }
}
