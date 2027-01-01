import AppKit
import StreamLink

/// LobeHub Remote's home page process: finds LobeHub's helper (starting LobeHub in the background
/// when it is not running), subscribes to the computer list, and keeps the window's model current
/// with the viewer apps on disk, which of them run, and what was opened recently.
public final class HomeController: NSObject {
  public let host: URL?
  private let socketPath: () -> String?
  /// How long to wait for LobeHub's helper before saying LobeHub is not running.
  private let hostWait: TimeInterval
  private var link: ViewerLinkClient?
  private var window: HomeWindow!
  private var devices: [HomeDevice]?
  private var signedIn: Bool?
  private var waitingSince: Date?
  private var observers: [NSObjectProtocol] = []

  /// `host`: the LobeHub.app around this one; `socketPath`: where its helper listens, read again on each try.
  public init(host: URL?, socketPath: @escaping () -> String?, hostWait: TimeInterval = 20) {
    self.host = host
    self.socketPath = socketPath
    self.hostWait = hostWait
    super.init()
    var actions = HomeActions(
      openDesktop: { [weak self] in self?.open($0, rdp: false) },
      highPerformance: { [weak self] in self?.open($0, rdp: true) },
      openApp: { url in NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) },
      openLobeHub: { [weak self] in self?.openLobeHub() },
      showAppsFolder: { NSWorkspace.shared.activateFileViewerSelecting([ProxyAppScan.defaultRoot]) },
      retry: { [weak self] in self?.retry() })
    actions.pair = { [weak self] device in
      guard let link = self?.link else {
        self?.window.showPairState(HomePairState(deviceId: device.id, stage: "failed", reason: "no_app"))
        return
      }
      link.startPair(deviceId: device.id)
    }
    actions.cancelPair = { [weak self] in self?.link?.cancelPair(sessionId: $0) }
    window = HomeWindow(actions: actions)
    let center = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
      observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.rebuild() })
    }
    observers.append(NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) {
      [weak self] _ in self?.rebuild()
    })
  }

  public func start() {
    window.show()
    rebuild()
    connect(launching: true)
  }

  public func reopen() { window.show() }

  #if LOBEHUB_TEST_HOOKS
  /// Screenshots: the pair sheet at `state`.
  public func previewPair(_ state: HomePairState) { window.previewPair(state) }
  #endif

  /// For a run without a helper (development screenshots): the list as given, on tab `tab`.
  public func show(devices: [HomeDevice]?, signedIn: Bool?, tab: Int = 0, status: HomeStatus = .live) {
    self.devices = devices
    self.signedIn = signedIn
    window.window.orderFront(nil)
    window.setStatus(status)
    rebuild()
    window.select(tab: tab)
  }

  // MARK: -

  /// Finds the helper; `launching` starts LobeHub first. Past `hostWait` the page says LobeHub is not
  /// running and offers to open it, and keeps looking.
  private func connect(launching: Bool) {
    guard link == nil else { return }
    if let path = socketPath(), let link = ViewerLinkClient(socketPath: (path as NSString).expandingTildeInPath) {
      waitingSince = nil
      attach(link)
      return
    }
    if launching, let host { HostLauncher.launch(host) }
    let since = waitingSince ?? Date()
    waitingSince = since
    window.setStatus(host == nil || Date().timeIntervalSince(since) > hostWait ? .noHost : .connecting)
    DispatchQueue.main.asyncAfter(deadline: .now() + (launching ? 0.5 : 1)) { [weak self] in self?.connect(launching: false) }
  }

  private func attach(_ link: ViewerLinkClient) {
    self.link = link
    window.setStatus(devices == nil && signedIn == nil ? .connecting : .live)
    link.onDevices = { [weak self] devices, signedIn, reason in
      DispatchQueue.main.async {
        guard let self else { return }
        if reason == "unavailable" {
          self.window.setStatus(.unavailable)
          return
        }
        self.devices = devices ?? self.devices
        self.signedIn = signedIn
        self.window.setStatus(.live)
        self.rebuild()
      }
    }
    link.onClose = { [weak self] in
      DispatchQueue.main.async {
        // LobeHub quit or restarted its helper: find it again, starting LobeHub if it stays away.
        guard let self else { return }
        self.link = nil
        self.connect(launching: false)
      }
    }
    link.onPairState = { [weak self] deviceId, sessionId, stage, code, reason in
      DispatchQueue.main.async {
        self?.window.showPairState(HomePairState(deviceId: deviceId, sessionId: sessionId, stage: stage, code: code, reason: reason))
      }
    }
    link.subscribeHome()
  }

  private func open(_ device: HomeDevice, rdp: Bool) {
    guard let link else {
      connect(launching: true)
      return
    }
    link.openViewer(deviceId: device.id, name: device.name, rdp: rdp)
  }

  private func retry() {
    if let link { link.subscribeHome() } else { connect(launching: true) }
  }

  private func rebuild() {
    let apps = ProxyAppScan.scan()
    let running = Set(NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier))
    let history = RemoteHistory.shared
    let model = HomeModel(devices: devices, signedIn: signedIn, apps: apps, running: running, recents: history.recents(),
                          thumbnail: { id in history.thumbnailURL(deviceId: id).flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil } },
                          connection: { history.connection(deviceId: $0) })
    window.update(model)
  }

  private func openLobeHub() {
    guard let host else { return }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    NSWorkspace.shared.openApplication(at: host, configuration: configuration)
    waitingSince = nil
    connect(launching: false)
  }
}
