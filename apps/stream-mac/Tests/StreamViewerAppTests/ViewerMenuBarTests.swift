import AppKit
import Testing
@testable import StreamViewerApp

@MainActor private func find(_ menu: NSMenu, _ title: String) -> NSMenuItem? {
  for item in menu.items {
    if item.title == title { return item }
    if let sub = item.submenu, let found = find(sub, title) { return found }
  }
  return nil
}

@MainActor @Test func theViewerHasTheMenusEveryMacAppHas() {
  var state = ViewerMenuBar.State(statsShown: false, sound: true, clipboardSync: false, pinned: false, live: true)
  var fitted = 0, stats = 0
  let bar = ViewerMenuBar(appName: "MacBook-Air.local", hooks: .init(
    state: { state }, fit: { fitted += 1 }, toggleStats: { stats += 1 }, toggleSound: {}, sendClipboard: {}, fetchClipboard: {},
    toggleSync: {}, togglePin: {}))
  let menu = bar.menu
  #expect(menu.items.count == 4)
  #expect(menu.items.dropFirst().map(\.submenu?.title) == [T("streaming.menu.edit"), T("streaming.menu.view"), T("streaming.menu.window")])
  let quit = find(menu, T("streaming.menu.quit", ["name": "MacBook-Air.local"]))
  #expect(quit?.keyEquivalent == "q" && quit?.action == #selector(NSApplication.terminate(_:)))
  #expect(find(menu, T("streaming.menu.hide", ["name": "MacBook-Air.local"]))?.keyEquivalent == "h")
  #expect(find(menu, T("streaming.menu.minimize"))?.action == #selector(NSWindow.performMiniaturize(_:)))
  #expect(find(menu, T("streaming.menu.fullScreen"))?.keyEquivalentModifierMask == [.control, .command])
  #expect(bar.windowMenu.title == T("streaming.menu.window"))

  // View follows the window: the stats item says what it will do, and runs the toolbar's action.
  let view = menu.items[2].submenu!
  bar.menuNeedsUpdate(view)
  #expect(find(view, T("streaming.stats.show")) != nil)
  state.statsShown = true
  bar.menuNeedsUpdate(view)
  let hide = find(view, T("streaming.stats.hide"))
  #expect(hide != nil)
  if let hide { _ = hide.target?.perform(hide.action, with: hide) }
  #expect(stats == 1)
  let fit = find(view, T("streaming.fitWindow"))
  if let fit { _ = fit.target?.perform(fit.action, with: fit) }
  #expect(fitted == 1)
}

@MainActor @Test func theViewMenuKeepsTheOtherMacsDockShownWhereThatMacCan() {
  var state = ViewerMenuBar.State(statsShown: false, sound: true, clipboardSync: nil, pinned: false, live: true)
  var toggled = 0
  let bar = ViewerMenuBar(appName: "Mac Studio", hooks: .init(
    state: { state }, fit: {}, toggleStats: {}, toggleSound: {}, sendClipboard: {}, fetchClipboard: {},
    toggleSync: {}, togglePin: {}, toggleDock: { toggled += 1 }))
  let view = bar.menu.items[2].submenu!
  bar.menuNeedsUpdate(view)
  #expect(find(view, T("streaming.menu.keepDock")) == nil)
  state.keepDock = false
  bar.menuNeedsUpdate(view)
  let item = find(view, T("streaming.menu.keepDock"))
  #expect(item?.state == .off)
  if let item { _ = item.target?.perform(item.action, with: item) }
  #expect(toggled == 1)
  state.keepDock = true
  bar.menuNeedsUpdate(view)
  #expect(find(view, T("streaming.menu.keepDock"))?.state == .on)
}
