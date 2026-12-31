import AppKit
import StreamViewerApp

// The viewer app for one remote Mac or one of its apps (design "代理 app"). A generated copy carries
// what it stands for in Info.plist: LHRemoteDeviceId, LHRemoteName, LHViewerSocket, and for an app
// LHRemoteBundleId; for development the same come as --device, --name, --socket, --bundle. With a
// bundle id it shows that app's windows as local windows (--window <id> picks one to start with);
// without, the Mac's whole screen.

func setting(_ flag: String, _ key: String) -> String? {
  if let index = CommandLine.arguments.firstIndex(of: flag), index + 1 < CommandLine.arguments.count {
    return CommandLine.arguments[index + 1]
  }
  return Bundle.main.object(forInfoDictionaryKey: key) as? String
}

func argumentValues(_ flag: String) -> [String] {
  CommandLine.arguments.indices.compactMap { index in
    CommandLine.arguments[index] == flag && index + 1 < CommandLine.arguments.count ? CommandLine.arguments[index + 1] : nil
  }
}

/// Posted by the helper when another window of a running proxy's app is popped out; the object is
/// the proxy's bundle id.
let popOutNotification = Notification.Name("com.lobehub.remote.pop-out")

final class AppDelegate: NSObject, NSApplicationDelegate {
  var remote: RemoteWindow?
  var proxy: ProxyAppController?

  func applicationDidFinishLaunching(_ notification: Notification) {
    guard let deviceId = setting("--device", "LHRemoteDeviceId"), let socket = setting("--socket", "LHViewerSocket") else {
      fail("This viewer does not know which computer to open.")
      return
    }
    let socketPath = (socket as NSString).expandingTildeInPath
    if let link = ViewerLinkClient(socketPath: socketPath) {
      start(link, deviceId: deviceId)
      return
    }
    // Opened from the Dock or Spotlight with LobeHub quit: start it in the background and wait.
    guard let host = setting("--host", "LHHostApp").map({ URL(fileURLWithPath: $0) }) else {
      fail("LobeHub is not running its streaming helper.")
      return
    }
    DispatchQueue.global(qos: .userInitiated).async {
      let link = HostLauncher.connect({ ViewerLinkClient(socketPath: socketPath) }, launch: { HostLauncher.launch(host) })
      DispatchQueue.main.async {
        if let link { self.start(link, deviceId: deviceId) } else { self.fail("LobeHub did not start its streaming helper.") }
      }
    }
  }

  private func start(_ link: ViewerLinkClient, deviceId: String) {
    let name = setting("--name", "LHRemoteName") ?? deviceId
    let relayOnly = CommandLine.arguments.contains("--relay-only")
    if let bundleId = setting("--bundle", "LHRemoteBundleId") {
      installMenu()
      let windows = argumentValues("--window").compactMap(Int.init)
      let at = setting("--at", "").flatMap { value -> CGPoint? in
        let parts = value.split(separator: ",").compactMap { Double($0) }
        return parts.count == 2 ? CGPoint(x: parts[0], y: parts[1]) : nil
      }
      let proxy = ProxyAppController(link: link, deviceId: deviceId, bundleId: bundleId, relayOnly: relayOnly, windows: windows,
                                     at: windows.first.flatMap { id in at.map { [id: $0] } } ?? [:])
      proxy.onEnded = { [weak self] reason in self?.ended(reason, name: name) }
      self.proxy = proxy
      DistributedNotificationCenter.default().addObserver(forName: popOutNotification, object: Bundle.main.bundleIdentifier, queue: .main) { note in
        guard let windowId = note.userInfo?["windowId"] as? Int else { return }
        let x = note.userInfo?["x"] as? Double, y = note.userInfo?["y"] as? Double
        proxy.take(windowId: windowId, at: x.flatMap { x in y.map { CGPoint(x: x, y: $0) } }.flatMap { $0.x.isNaN ? nil : $0 })
      }
      proxy.start()
    } else {
      let remote = RemoteWindow(link: link, deviceId: deviceId, name: name, relayOnly: relayOnly,
                                first: setting("--udid", "LHRemoteUdid").map { .simulator(udid: $0) })
      self.remote = remote
      DistributedNotificationCenter.default().addObserver(forName: Notification.Name("com.lobehub.remote.select"),
                                                          object: Bundle.main.bundleIdentifier, queue: .main) { note in
        if let udid = note.userInfo?["udid"] as? String { remote.select(.simulator(udid: udid)) }
      }
      #if LOBEHUB_TEST_HOOKS
      // End-to-end builds only (package-apps.sh --test-hooks), with the LHRemoteTestInput default set:
      // a click without the pointer.
      DistributedNotificationCenter.default().addObserver(forName: Notification.Name("com.lobehub.remote.test-click"),
                                                          object: Bundle.main.bundleIdentifier, queue: .main) { note in
        guard UserDefaults.standard.bool(forKey: "LHRemoteTestInput"),
              let x = note.userInfo?["x"] as? Double, let y = note.userInfo?["y"] as? Double,
              let top = NSScreen.screens.first?.frame.maxY else { return }
        remote.click(atScreen: NSPoint(x: x, y: top - y))
      }
      #endif
      remote.start()
    }
    NSApp.activate()
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { proxy == nil }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !hasVisibleWindows { proxy?.reopen() }
    return true
  }

  @objc func quitRemoteApp(_ sender: Any?) {
    proxy?.quitRemote()
    NSApp.terminate(nil)
  }

  /// A proxy shows its app's name in the menu bar, with Quit quitting the remote app.
  private func installMenu() {
    let title = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? ProcessInfo.processInfo.processName
    let menu = NSMenu()
    let appItem = NSMenuItem()
    let appMenu = NSMenu(title: title)
    appMenu.addItem(withTitle: String(localized: "Quit \(title)"), action: #selector(quitRemoteApp(_:)), keyEquivalent: "q").target = self
    appItem.submenu = appMenu
    menu.addItem(appItem)
    NSApp.mainMenu = menu
  }

  private func ended(_ reason: String?, name: String) {
    guard reason != nil, reason != "viewer_closed" else {
      NSApp.terminate(nil)
      return
    }
    let alert = NSAlert()
    alert.messageText = String(localized: "\(name) is no longer connected.")
    alert.informativeText = reason ?? ""
    alert.runModal()
    NSApp.terminate(nil)
  }

  private func fail(_ message: String) {
    let alert = NSAlert()
    alert.messageText = message
    alert.runModal()
    NSApp.terminate(nil)
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
