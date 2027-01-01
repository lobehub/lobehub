import AppKit
import StreamLink
import StreamProtocol

/// A remote app as a local one (design "代理 app"): its windows on the remote Mac become fusion
/// windows here, under this app's own name and Dock icon. Opened from the Dock or Spotlight it starts
/// the remote app and takes its windows; opened for a popped-out window it takes that one. ⌘Q quits
/// the remote app. New windows of the app appear here as they open there (window-opened), its menus
/// and popovers beside the window they belong to.
public final class ProxyAppController: NSObject {
  public let session: RemoteSession
  private let link: ViewerLinkClient
  private let deviceId: String
  private let bundleId: String
  private let relayOnly: Bool
  private let placement: FusionPlacement
  private var fusion: [Int: FusionWindow] = [:]
  private let cursors = FusionCursors()
  private var asked: Set<Int>
  /// Where popped-out windows start (screen points, top left): where they were in the viewer.
  private var anchors: [Int: CGPoint]
  private var started = false
  private var launch = ProxyLaunch()
  /// Windows the person closed here: a list that still has them (closing takes a moment) does not reopen them.
  private var closedHere: Set<Int> = []
  private var state = ProxyState()
  private var notice: String? { state.notice }
  public var onEnded: ((String?) -> Void)?
  /// The remote app's menus as this app's (its own menu's Quit quits both).
  private lazy var menuBar: RemoteMenuBar = {
    let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? ProcessInfo.processInfo.processName
    let bar = RemoteMenuBar(appName: name)
    bar.onPress = { [weak self] path, title in
      guard let self else { return }
      self.send(.menuAction(.init(bundleId: self.bundleId, path: path, title: title)))
    }
    bar.onQuit = { [weak self] in
      self?.quitRemote()
      NSApp.terminate(nil)
    }
    return bar
  }()
  private var activation: NSObjectProtocol?

  public init(link: ViewerLinkClient, deviceId: String, bundleId: String, relayOnly: Bool, windows: [Int], at anchors: [Int: CGPoint] = [:]) {
    placement = FusionPlacement(deviceId: deviceId, bundleId: bundleId)
    self.anchors = anchors
    self.link = link
    self.deviceId = deviceId
    self.bundleId = bundleId
    self.relayOnly = relayOnly
    asked = Set(windows)
    session = RemoteSession(link: link)
    super.init()
    link.onControlOpen = { [weak self] in DispatchQueue.main.async { self?.connected() } }
    link.onControl = { [weak self] control in DispatchQueue.main.async { self?.control(control) } }
    link.onWindowVideo = { [weak self] windowId, unit in
      DispatchQueue.main.async {
        guard let self else { return }
        if self.lastOpened == Int(windowId) { self.lastOpened = nil }  // it has its picture
        self.fusion[Int(windowId)]?.show(unit)
      }
    }
    link.onState = { [weak self] state, reason in
      guard state == "ended" else { return }
      DispatchQueue.main.async { self?.ended(reason) }
    }
    link.onClose = { [weak self] in DispatchQueue.main.async { self?.ended("helper_gone") } }
  }

  /// Opens the session as this app: its windows' frames and the app's own sound, nothing else.
  public func start() { link.open(deviceId: deviceId, relayOnly: relayOnly, main: false, bundleId: bundleId) }

  /// Another window of this app was popped out while it runs.
  public func take(windowId: Int, at: CGPoint? = nil) {
    if let at { anchors[windowId] = at }
    guard started else {
      asked.insert(windowId)
      return
    }
    open(windowId)
  }

  /// The Dock icon was clicked with no window here: bring the app up there (it opens a window).
  public func reopen() {
    guard started, launch.begin() else { return }
    // An explicit Dock click may take back windows previously returned to the desktop.
    closedHere.removeAll()
    send(.launchApp(.init(bundleId: bundleId)))
  }

  private func showFailure(_ failure: ControlMessage.Windows.LaunchFailure) {
    let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? bundleId
    let alert = NSAlert()
    alert.messageText = String(localized: "Couldn’t open “\(name)”")
    switch failure {
    case .missing:
      alert.informativeText = String(localized: "The app couldn’t be found on the other Mac. Check whether it’s still installed there.")
    case .failed:
      alert.informativeText = String(localized: "The other Mac couldn’t launch the app. Try opening it directly on that Mac.")
    case .noWindow:
      alert.informativeText = String(localized: "There’s no window to stream yet. Open a window on the other Mac, then try again.")
    case .listFailed:
      alert.informativeText = String(localized: "Couldn’t get the window list. Check screen recording access on the other Mac.")
    }
    alert.addButton(withTitle: String(localized: "Try Again"))
    alert.addButton(withTitle: String(localized: "Cancel"))
    if alert.runModal() == .alertFirstButtonReturn { reopen() }
  }

  /// ⌘Q: quits the remote app, then this one.
  public func quitRemote() {
    send(.quitApp(.init(bundleId: bundleId)))
    session.close()
  }

  // MARK: -

  private func askForMenus() { send(.appMenu(.init(bundleId: bundleId))) }

  private func connected() {
    started = true
    let info = Bundle.main.infoDictionary ?? [:]
    let name = info["LHRemoteName"] as? String ?? deviceId
    RemoteHistory.shared.record(RecentEntry(deviceId: deviceId, name: name, bundleId: bundleId,
                                            appName: ProxyAppScan.read(Bundle.main.bundleURL)?.appName))
    askForMenus()
    // Coming to the front: the menus may have changed meanwhile (another document, another state).
    activation = activation ?? NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil,
                                                                      queue: .main) { [weak self] _ in self?.askForMenus() }
    let screen = NSScreen.main?.frame.size ?? CGSize(width: 1440, height: 900)
    let scale = NSScreen.main?.backingScaleFactor ?? 2
    let hello: [String: Any] = [
      "type": "hello", "protocol": 1, "viewerName": Host.current().localizedName ?? "Mac",
      "decoders": ["h264": true, "hevc": true], "windows": true,
      "viewport": ["width": Int(screen.width * scale), "height": Int(screen.height * scale)],
    ]
    if let data = try? JSONSerialization.data(withJSONObject: hello), let message = StreamProtocol.parseControl(data) { send(message) }
    if asked.isEmpty {
      reopen()
    } else {
      for windowId in asked { open(windowId) }
    }
  }

  private func control(_ message: ControlMessage) {
    switch message {
    case let .windows(list):
      guard let result = launch.receive(list, for: bundleId) else { return }
      if let failure = result.failure, fusion.isEmpty {
        showFailure(failure)
        return
      }
      let mine = result.windows
      closedHere.formIntersection(mine.map(\.id))
      for window in mine where fusion[window.id] == nil && !closedHere.contains(window.id) { open(window.id, title: window.title) }
    case let .windowOpened(opened) where opened.window.bundleId == bundleId:
      // A menu or popover goes with its window; one whose window is not here is not shown.
      if let parentId = opened.parentId {
        guard let parent = fusion[parentId] else { return }
        open(opened.window.id, title: opened.window.title, parent: parent)
        fusion[opened.window.id]?.pictureInsets = FusionWindow.contentInsets(frame: opened.frame, content: opened.content)
      } else {
        open(opened.window.id, title: opened.window.title)
      }
    case let .cursor(cursor): cursors.show(cursor, in: fusion.values.map(\.view))
    case let .appMenuData(data) where data.bundleId == bundleId: menuBar.show(data.menus)
    case let .windowStream(stream):
      fusion[stream.windowId]?.applyAlpha(stream)
    case let .windowFrame(change):
      fusion[change.windowId]?.follow(change)
      FusionWindow.log.info("frame \(change.windowId) buttons \(String(describing: change.buttons), privacy: .public) background \(change.buttonsBackground ?? "-", privacy: .public) radius \(change.cornerRadius ?? -1)")
    case let .windowPlacement(placement):
      state.limited = placement.mode == .inPlace
      for window in fusion.values { window.setNotice(notice) }
    case let .peerActivity(activity):
      state.busy = activity.active
      for window in fusion.values { window.setNotice(notice) }
    case let .screenLock(lock):
      state.locked = lock.locked
      for window in fusion.values { window.setNotice(notice) }
    case let .windowClosed(ref):
      for id in FusionWindow.family(of: ref.windowId, parents: fusion.compactMapValues(\.parentId)) {
        close(id)
      }
    case let .consent(consent) where consent.state == .denied:
      ended("consent_denied")
    case let .error(error) where error.code == "too_many_windows":
      // Every app of that Mac hears it; the one that just asked takes its window away and says why.
      guard let id = lastOpened else { return }
      fusion.removeValue(forKey: id)?.close()
      lastOpened = nil
      Self.tooManyWindows()
    default: break
    }
  }

  /// The window opened last, until its first picture.
  private var lastOpened: Int?

  private static func tooManyWindows() {
    let alert = NSAlert()
    alert.messageText = String(localized: "That Mac is already showing as many windows as it can")
    alert.informativeText = String(localized: "Close one of its windows here to open another.")
    alert.runModal()
  }

  private func open(_ windowId: Int, title: String = "", parent: FusionWindow? = nil) {
    guard fusion[windowId] == nil else { return }
    let window = FusionWindow(windowId: windowId, title: title)
    window.startAt = anchors.removeValue(forKey: windowId)
    if parent == nil, window.startAt == nil, !fusion.values.contains(where: { $0.parentId == nil }) {
      window.restoredFrame = placement.restoredFrame()
    }
    cursors.apply(to: window.view)
    if let parent { window.attach(to: parent) }
    window.setNotice(notice)
    window.onInput = { [weak self, session] in if self?.state.takesInput != false { session.input($0) } }
    // Files let go on it go into that window on the other Mac.
    window.view.onDropFiles = { [session] urls, point in session.drop(urls, x: point.x, y: point.y, windowId: windowId) }
    window.onResized = { [weak self] size in
      self?.send(.resizeWindow(.init(windowId: windowId, width: Double(size.width), height: Double(size.height))))
    }
    window.onFocus = { [weak self] in
      self?.send(.focusWindow(.init(windowId: windowId)))
      self?.session.setInStream(true)
    }
    window.onCloseRemote = { [weak self] in
      self?.closedHere.insert(windowId)
      self?.send(.windowAction(.init(windowId: windowId, action: .close)))
    }
    window.onZoomRemote = { [weak self] in self?.send(.windowAction(.init(windowId: windowId, action: .zoom))) }
    window.onNeedKeyframe = { [link] in link.requestKeyframe(windowId: windowId) }
    window.onQuit = { NSApp.terminate(nil) }
    window.onPutBack = { [weak self] in
      guard let self else { return }
      // Its panels and menus go back with it.
      let parents = self.fusion.compactMapValues(\.parentId)
      for id in FusionWindow.family(of: windowId, parents: parents) {
        self.closedHere.insert(id)
        self.send(.closeWindow(.init(windowId: id)))
        self.close(id)
      }
    }
    fusion[windowId] = window
    lastOpened = windowId
    send(.openWindow(.init(windowId: windowId, alpha: parent == nil ? nil : true)))
  }

  private func close(_ id: Int) {
    guard let window = fusion.removeValue(forKey: id) else { return }
    if lastOpened == id { lastOpened = nil }
    if window.parentId == nil, window.remoteFrame != nil, !fusion.values.contains(where: { $0.parentId == nil }) {
      placement.save(window.window)
    }
    window.close()
  }

  /// The Dock's Quit and a lost connection can end the proxy without a window-closed reply.
  public func rememberPlacement() {
    let roots = fusion.values.filter { $0.parentId == nil && $0.remoteFrame != nil }
    if let front = roots.min(by: { $0.window.orderedIndex < $1.window.orderedIndex }) {
      placement.save(front.window)
    }
  }

  private func ended(_ reason: String?) {
    rememberPlacement()
    for window in fusion.values { window.close() }
    fusion = [:]
    onEnded?(reason)
  }

  private func send(_ message: ControlMessage) { link.send(message) }
}

/// What the windows of a remote app say over their picture, and whether they pass input on.
struct ProxyState {
  /// The other Mac has no virtual display for the windows.
  var limited = false
  /// Someone is using the other Mac.
  var busy = false
  /// The other Mac is locked: its windows are not shown and typing would reach its password field.
  var locked = false

  var takesInput: Bool { !locked }

  var notice: String? {
    if locked { return String(localized: "That Mac is locked: unlock it from its own viewer to use its windows") }
    if busy { return String(localized: "Someone is using that Mac: its windows are not brought forward for you") }
    if limited { return String(localized: "No virtual display there: pointing may reach the window in front") }
    return nil
  }
}

/// Coalesce repeated Dock clicks until the publisher answers. Older publishers only return
/// a window list, so an empty result cannot reliably tell us the app was removed.
struct ProxyLaunch {
  private var pending = false

  mutating func begin() -> Bool {
    guard !pending else { return false }
    pending = true
    return true
  }

  mutating func receive(_ list: ControlMessage.Windows, for bundleId: String)
    -> (windows: [WindowEntry], failure: ControlMessage.Windows.LaunchFailure?)? {
    guard pending, list.launchBundleId == nil || list.launchBundleId == bundleId else { return nil }
    pending = false
    let windows = list.windows.filter { $0.bundleId == bundleId }
    return (windows, windows.isEmpty ? list.launchFailure ?? .noWindow : nil)
  }
}
