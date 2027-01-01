import AppKit
import StreamProtocol

/// The viewer's own menu bar: what every Mac app has (About, Hide, Quit, Minimize, Full Screen) and
/// the toolbar's actions with their shortcuts, in LobeHub's language. A shortcut reaches it while the
/// keys are this Mac's (the pointer outside the picture); inside, they go to the other Mac.
final class ViewerMenuBar: NSObject, NSMenuDelegate {
  struct State {
    var statsShown: Bool
    var sound: Bool
    /// nil where the other Mac cannot sync.
    var clipboardSync: Bool?
    var pinned: Bool
    var live: Bool
    var fullScreen = false
    var toolbarShown = true
    /// The other Mac's Dock stays shown; nil where it cannot be asked to.
    var keepDock: Bool?
  }

  struct Hooks {
    var state: () -> State
    var fit: () -> Void
    var toggleStats: () -> Void
    var toggleSound: () -> Void
    var sendClipboard: () -> Void
    var fetchClipboard: () -> Void
    var toggleSync: () -> Void
    var togglePin: () -> Void
    var toggleToolbar: () -> Void = {}
    /// The other Mac's spaces and Mission Control (FullScreenKeys.remote).
    var remoteGesture: (InputMessage.Gesture.Kind) -> Void = { _ in }
    var toggleDock: () -> Void = {}
  }

  let menu = NSMenu()
  let windowMenu: NSMenu
  private let hooks: Hooks
  private let editMenu: NSMenu
  private let viewMenu: NSMenu

  init(appName: String, hooks: Hooks) {
    self.hooks = hooks
    editMenu = NSMenu(title: T("streaming.menu.edit"))
    viewMenu = NSMenu(title: T("streaming.menu.view"))
    windowMenu = NSMenu(title: T("streaming.menu.window"))
    super.init()
    let names = ["name": appName]

    let app = NSMenu(title: appName)
    app.addItem(Self.plain(T("streaming.menu.about", names), #selector(NSApplication.orderFrontStandardAboutPanel(_:))))
    app.addItem(.separator())
    app.addItem(Self.plain(T("streaming.menu.hide", names), #selector(NSApplication.hide(_:)), "h"))
    app.addItem(Self.plain(T("streaming.menu.hideOthers"), #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
    app.addItem(Self.plain(T("streaming.menu.showAll"), #selector(NSApplication.unhideAllApplications(_:))))
    app.addItem(.separator())
    app.addItem(Self.plain(T("streaming.menu.quit", names), #selector(NSApplication.terminate(_:)), "q"))

    windowMenu.addItem(Self.plain(T("streaming.menu.minimize"), #selector(NSWindow.performMiniaturize(_:)), "m"))
    windowMenu.addItem(Self.plain(T("streaming.menu.zoom"), #selector(NSWindow.performZoom(_:))))
    windowMenu.addItem(.separator())
    windowMenu.addItem(ClosureMenuItem(title: T("streaming.menu.pin"), run: hooks.togglePin))
    windowMenu.addItem(.separator())
    windowMenu.addItem(Self.plain(T("streaming.menu.bringAllToFront"), #selector(NSApplication.arrangeInFront(_:))))

    for (title, submenu) in [(appName, app), (editMenu.title, editMenu), (viewMenu.title, viewMenu), (windowMenu.title, windowMenu)] {
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      item.submenu = submenu
      menu.addItem(item)
    }
    for submenu in [editMenu, viewMenu, windowMenu] { submenu.delegate = self }
    menuNeedsUpdate(editMenu)
    menuNeedsUpdate(viewMenu)
  }

  /// Makes it the app's menu bar, its Window menu the one AppKit lists the windows in.
  func install() {
    NSApp.mainMenu = menu
    NSApp.windowsMenu = windowMenu
  }

  func menuNeedsUpdate(_ menu: NSMenu) {
    let state = hooks.state()
    if menu === editMenu {
      menu.removeAllItems()
      menu.addItem(action(T("streaming.clipboard.send"), hooks.sendClipboard, enabled: state.live))
      menu.addItem(action(T("streaming.clipboard.fetch"), hooks.fetchClipboard, enabled: state.live))
      if let sync = state.clipboardSync {
        menu.addItem(.separator())
        let item = action(T("streaming.clipboard.sync"), hooks.toggleSync, enabled: state.live)
        item.state = sync ? .on : .off
        menu.addItem(item)
      }
    } else if menu === viewMenu {
      menu.removeAllItems()
      menu.addItem(action(T("streaming.fitWindow"), hooks.fit, key: "0"))
      menu.addItem(.separator())
      menu.addItem(action(T(state.sound ? "streaming.sound.on" : "streaming.sound.off"), hooks.toggleSound, enabled: state.live))
      menu.addItem(action(T(state.statsShown ? "streaming.stats.hide" : "streaming.stats.show"), hooks.toggleStats))
      menu.addItem(.separator())
      if state.fullScreen {
        // In full screen the toolbar stays away until asked for; the keys stay on this Mac (FullScreenKeys).
        let toolbar = action(T(state.toolbarShown ? "streaming.menu.hideToolbar" : "streaming.menu.showToolbar"), hooks.toggleToolbar,
                             key: FullScreenKeys.toolbar)
        toolbar.keyEquivalentModifierMask = [.control, .command]
        menu.addItem(toolbar)
      }
      menu.addItem(Self.plain(T("streaming.menu.fullScreen"), #selector(NSWindow.toggleFullScreen(_:)), "f", [.control, .command]))
      // What a Dock swipe does on the other Mac, for when the swipe is not taken (in a window, or
      // without the permission).
      if state.live {
        menu.addItem(.separator())
        for (title, gesture, key) in FullScreenKeys.remote {
          let item = action(T(title), { [hooks] in hooks.remoteGesture(gesture) }, key: key)
          item.keyEquivalentModifierMask = [.control, .option]
          menu.addItem(item)
        }
        if let keepDock = state.keepDock {
          let item = action(T("streaming.menu.keepDock"), hooks.toggleDock)
          item.state = keepDock ? .on : .off
          menu.addItem(item)
        }
      }
    } else if menu === windowMenu, let pin = menu.items.first(where: { $0 is ClosureMenuItem }) {
      pin.title = T(state.pinned ? "streaming.menu.unpin" : "streaming.menu.pin")
    }
  }

  private func action(_ title: String, _ run: @escaping () -> Void, key: String = "", enabled: Bool = true) -> NSMenuItem {
    let item = ClosureMenuItem(title: title, run: run)
    item.keyEquivalent = key
    item.isEnabled = enabled
    return item
  }

  /// An item AppKit sends up the responder chain (the window or the app handle it).
  private static func plain(_ title: String, _ action: Selector, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
    item.keyEquivalentModifierMask = modifiers
    return item
  }
}
