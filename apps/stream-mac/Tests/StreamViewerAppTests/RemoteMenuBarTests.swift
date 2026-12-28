import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

private typealias Item = ControlMessage.MenuItem

private let textEdit: [Item] = [
  Item(title: "TextEdit", enabled: true, items: [
    Item(title: "About TextEdit", enabled: true),
    Item(title: "", enabled: false, separator: true),
    Item(title: "Hide TextEdit", enabled: true, key: "h", modifiers: [.command]),
    Item(title: "Quit TextEdit", enabled: true, key: "q", modifiers: [.command]),
  ]),
  Item(title: "File", enabled: true, items: [
    Item(title: "Save…", enabled: true, key: "s", modifiers: [.command]),
    Item(title: "Duplicate", enabled: false, key: "s", modifiers: [.command, .shift]),
    Item(title: "Format", enabled: true, items: [Item(title: "Plain Text", enabled: true, checked: true)]),
  ]),
]

@MainActor @Test func theRemoteAppsMenusBecomeThisAppsMenuBar() throws {
  _ = NSApplication.shared
  let bar = RemoteMenuBar(appName: "TextEdit").menu(for: textEdit)
  #expect(bar.items.count == 2)
  let file = try #require(bar.items[1].submenu)
  #expect(bar.items[1].title == "File")
  #expect(file.items[0].keyEquivalent == "s" && file.items[0].keyEquivalentModifierMask == [.command])
  #expect(file.items[1].keyEquivalentModifierMask == [.command, .shift] && !file.items[1].isEnabled)
  #expect(file.items[2].submenu?.items.first?.state == .on)
  let app = try #require(bar.items[0].submenu)
  #expect(app.items.map(\.title) == ["About TextEdit", "", "Hide TextEdit", "Quit TextEdit"])
  #expect(app.items[1].isSeparatorItem)
}

@MainActor @Test func pickingAnItemPressesItOnTheOtherMacButQuitAndHideActHere() throws {
  _ = NSApplication.shared
  let menuBar = RemoteMenuBar(appName: "TextEdit")
  var pressed: [([Int], String)] = []
  var quit = false
  menuBar.onPress = { pressed.append(($0, $1)) }
  menuBar.onQuit = { quit = true }
  let bar = menuBar.menu(for: textEdit)
  let plain = try #require(bar.items[1].submenu?.items[2].submenu?.items[0])
  bar.items[1].submenu?.items[2].submenu?.performActionForItem(at: 0)
  #expect(pressed.count == 1 && pressed[0].0 == [1, 2, 0] && pressed[0].1 == plain.title)
  bar.items[0].submenu?.performActionForItem(at: 3)
  #expect(quit)
  #expect(bar.items[0].submenu?.items[2].action == #selector(NSApplication.hide(_:)))
  #expect(pressed.count == 1)
}

@MainActor @Test func newMenusWaitWhileAMenuIsOpenAndReplaceTheBarOnceItCloses() throws {
  _ = NSApplication.shared
  let menuBar = RemoteMenuBar(appName: "TextEdit")
  menuBar.show(textEdit)
  let shown = try #require(NSApp.mainMenu)
  // Replacing the bar under an open menu leaves that menu's windows on screen.
  NotificationCenter.default.post(name: NSMenu.didBeginTrackingNotification, object: shown)
  var fresh = textEdit
  fresh[1].items?.append(Item(title: "Export…", enabled: true))
  menuBar.show(fresh)
  #expect(NSApp.mainMenu === shown)
  #expect(shown.items[1].submenu?.items.count == 3) // and nothing changes in it meanwhile
  NotificationCenter.default.post(name: NSMenu.didEndTrackingNotification, object: shown)
  #expect(NSApp.mainMenu !== shown)
  #expect(NSApp.mainMenu?.items[1].submenu?.items.count == 4)
}

