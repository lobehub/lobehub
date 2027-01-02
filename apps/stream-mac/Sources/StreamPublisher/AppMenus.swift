import AppKit
import ApplicationServices
import StreamProtocol

/// A running app's menu bar through accessibility (design "代理 app"): read for its proxy app on the
/// viewer, and an item pressed there pressed here. The Apple menu is the system's, not the app's.
enum AppMenus {
  typealias Item = ControlMessage.MenuItem

  /// Its menus after the Apple menu; nil when the app is not running or has no menu bar to read.
  static func read(bundleId: String) -> [Item]? {
    guard let bar = menuBar(bundleId) else { return nil }
    var budget = ControlMessage.menuItemLimit
    return Array(children(bar).dropFirst()).map { barItem in
      Item(title: title(barItem), enabled: enabled(barItem), items: submenu(of: barItem).map { items(of: $0, depth: 2, budget: &budget) })
    }
  }

  /// Presses the item at `path` (as `read` numbers them) if it still has `title`.
  static func press(bundleId: String, path: [Int], title expected: String) -> Bool {
    guard let bar = menuBar(bundleId), !path.isEmpty else { return false }
    var level = Array(children(bar).dropFirst())
    var element: AXUIElement?
    for (depth, index) in path.enumerated() {
      guard level.indices.contains(index) else { return false }
      element = level[index]
      if depth < path.count - 1 {
        guard let menu = submenu(of: level[index]) else { return false }
        level = children(menu)
      }
    }
    guard let element, title(element) == expected else { return false }
    return AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
  }

  /// AX's key equivalent: the character, and kAXMenuItemModifier* flags (⌘ unless NoCommand).
  static func shortcut(char: String?, flags: Int) -> (key: String, modifiers: [Item.Modifier])? {
    guard let char, char.count == 1, let scalar = char.unicodeScalars.first, scalar.value >= 0x20, scalar.value < 0xF700 else { return nil }
    // Flags past the four (fn / globe) have no key equivalent the viewer can show.
    guard flags & ~15 == 0 else { return nil }
    var modifiers: [Item.Modifier] = []
    if flags & 8 == 0 { modifiers.append(.command) }
    if flags & 1 != 0 { modifiers.append(.shift) }
    if flags & 2 != 0 { modifiers.append(.option) }
    if flags & 4 != 0 { modifiers.append(.control) }
    return (char.lowercased(), modifiers)
  }

  private static func items(of menu: AXUIElement, depth: Int, budget: inout Int) -> [Item] {
    var result: [Item] = []
    for child in children(menu) {
      guard budget > 0, result.count < 500 else { break }
      budget -= 1
      let name = title(child)
      let sub = depth < ControlMessage.menuDepthLimit ? submenu(of: child) : nil
      if name.isEmpty, sub == nil {
        result.append(Item(title: "", enabled: false, separator: true))
        continue
      }
      let keys = shortcut(char: string(child, kAXMenuItemCmdCharAttribute), flags: (value(child, kAXMenuItemCmdModifiersAttribute) as? Int) ?? 0)
      let mark = string(child, kAXMenuItemMarkCharAttribute)
      result.append(Item(title: String(name.prefix(300)), enabled: enabled(child), key: keys?.key, modifiers: keys?.modifiers,
                         checked: mark.map { !$0.isEmpty } == true ? true : nil,
                         items: sub.map { items(of: $0, depth: depth + 1, budget: &budget) }))
    }
    return result
  }

  private static func menuBar(_ bundleId: String) -> AXUIElement? {
    guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first?.processIdentifier else { return nil }
    return value(AXUIElementCreateApplication(pid), kAXMenuBarAttribute).map { $0 as! AXUIElement }
  }

  private static func submenu(of item: AXUIElement) -> AXUIElement? {
    children(item).first { string($0, kAXRoleAttribute) == kAXMenuRole as String }
  }

  private static func children(_ element: AXUIElement) -> [AXUIElement] { (value(element, kAXChildrenAttribute) as? [AXUIElement]) ?? [] }
  private static func title(_ element: AXUIElement) -> String { string(element, kAXTitleAttribute) ?? "" }
  private static func enabled(_ element: AXUIElement) -> Bool { (value(element, kAXEnabledAttribute) as? Bool) ?? true }
  private static func string(_ element: AXUIElement, _ attribute: String) -> String? { value(element, attribute) as? String }
  private static func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var result: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, attribute as CFString, &result) == .success ? result : nil
  }
}
