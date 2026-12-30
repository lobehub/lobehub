import Foundation

// A followed app's menu bar (protocol.ts): its proxy app on the viewer shows the remote app's menus
// as its own, and an item picked there is pressed on the publisher.

extension ControlMessage {
  /// One menu item; `items` makes it a submenu. A separator has no title.
  public struct MenuItem: Codable, Equatable, Sendable {
    public enum Modifier: String, Codable, Sendable { case command, shift, option, control }
    public var checked: Bool?
    public var enabled: Bool
    public var items: [MenuItem]?
    /// The key equivalent's character (lowercase for a letter; shift is a modifier).
    public var key: String?
    public var modifiers: [Modifier]?
    public var separator: Bool?
    public var title: String
    public init(title: String, enabled: Bool, key: String? = nil, modifiers: [Modifier]? = nil, checked: Bool? = nil,
                separator: Bool? = nil, items: [MenuItem]? = nil) {
      self.title = title; self.enabled = enabled; self.key = key; self.modifiers = modifiers; self.checked = checked
      self.separator = separator; self.items = items
    }
  }
  /// publisher → viewer (app-menu-data): the app's menus after the Apple menu, its own first.
  public struct AppMenu: Codable, Equatable, Sendable {
    public var bundleId: String
    public var menus: [MenuItem]
    public init(bundleId: String, menus: [MenuItem]) { self.bundleId = bundleId; self.menus = menus }
  }
  /// viewer → publisher (menu-action): press the item at `path` (an index into `menus`, then into
  /// each submenu's items), which the viewer showed as `title`.
  public struct MenuAction: Codable, Equatable, Sendable {
    public var bundleId: String
    public var path: [Int]
    public var title: String
    public init(bundleId: String, path: [Int], title: String) { self.bundleId = bundleId; self.path = path; self.title = title }
  }

  /// At most this many items in all, this deep: a menu bar is not a data channel.
  public static let menuItemLimit = 4000
  public static let menuDepthLimit = 6

  static func menusAreValid(_ items: [MenuItem], depth: Int = 1, budget: inout Int) -> Bool {
    guard depth <= menuDepthLimit, items.count <= 500 else { return false }
    for item in items {
      budget -= 1
      guard budget >= 0, item.title.within(300), item.key?.within(16) ?? true, (item.modifiers?.count ?? 0) <= 4 else { return false }
      if let children = item.items, !menusAreValid(children, depth: depth + 1, budget: &budget) { return false }
    }
    return true
  }
}
