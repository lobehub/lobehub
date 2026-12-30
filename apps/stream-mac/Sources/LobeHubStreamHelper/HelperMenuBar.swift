import AppKit
import StreamHelper

/// The helper's menu bar item: while LobeHub is not there to show its streaming indicator, it says
/// who is viewing this Mac and lets the person here disconnect them.
final class HelperMenuBar: NSObject {
  private var item: NSStatusItem?
  private let disconnect: (String) -> Void
  private let takeBack: () -> Void

  init(disconnect: @escaping (String) -> Void, takeBack: @escaping () -> Void) {
    self.disconnect = disconnect
    self.takeBack = takeBack
  }

  /// Call on the main thread.
  func show(_ indicator: HelperIndicator) {
    guard indicator.visible else {
      if let item { NSStatusBar.system.removeStatusItem(item) }
      item = nil
      return
    }
    let item = self.item ?? NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    self.item = item
    item.button?.image = NSImage(systemSymbolName: "display", accessibilityDescription: String(localized: "This Mac is being viewed"))
    item.button?.contentTintColor = .systemGreen
    let menu = NSMenu()
    let header = NSMenuItem(title: String(localized: "Viewing this Mac"), action: nil, keyEquivalent: "")
    header.isEnabled = false
    menu.addItem(header)
    for session in indicator.sessions {
      let windows = session.windows ?? []
      let what = windows.isEmpty ? (session.source?.name.map { " — \($0)" } ?? "") : " — \(windows.joined(separator: ", "))"
      let viewer = switch session.guest {
      case .view: String(localized: "\(session.viewerName) (view only)")
      case .control: String(localized: "\(session.viewerName) (can control)")
      case nil: session.viewerName
      }
      let row = NSMenuItem(title: String(localized: "Disconnect \(viewer)\(what)"), action: #selector(disconnectOne(_:)), keyEquivalent: "")
      row.target = self
      row.representedObject = session.id
      menu.addItem(row)
    }
    if indicator.sessions.count > 1 {
      menu.addItem(.separator())
      let all = NSMenuItem(title: String(localized: "Disconnect Everyone"), action: #selector(disconnectAll(_:)), keyEquivalent: "")
      all.target = self
      all.representedObject = indicator.sessions.map(\.id)
      menu.addItem(all)
    }
    guard indicator.sessions.contains(where: { !($0.windows ?? []).isEmpty }) else {
      item.menu = menu
      return
    }
    menu.addItem(.separator())
    let back = NSMenuItem(title: String(localized: "Take Back Windows"), action: #selector(takeBackWindows(_:)), keyEquivalent: "")
    back.target = self
    menu.addItem(back)
    item.menu = menu
  }

  @objc private func takeBackWindows(_ sender: NSMenuItem) { takeBack() }

  @objc private func disconnectOne(_ sender: NSMenuItem) {
    if let id = sender.representedObject as? String { disconnect(id) }
  }

  @objc private func disconnectAll(_ sender: NSMenuItem) {
    (sender.representedObject as? [String])?.forEach(disconnect)
  }
}
