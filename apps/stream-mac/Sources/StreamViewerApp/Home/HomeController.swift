import AppKit
import StreamLink

/// LobeHub Remote's home page process: finds LobeHub's helper (starting LobeHub in the background
/// when it is not running), subscribes to the computer list, and keeps the window's model current
/// with the viewer apps on disk, which of them run, and what was opened recently.
public final class HomeController: NSObject {
  public let host: URL?
  private let socketPath: () -> String?
  private var link: ViewerLinkClient?
  private var window: HomeWindow!
  private var devices: [HomeDevice]?
  private var signedIn: Bool?
  private var observers: [NSObjectProtocol] = []

  /// `host`: the LobeHub.app around this one; `socketPath`: where its helper listens, read again on each try.
  public init(host: URL?, socketPath: @escaping () -> String?) {
    self.host = host
    self.socketPath = socketPath
    super.init()
    window = HomeWindow(actions: HomeActions(
      openDesktop: { [weak self] in self?.link?.openViewer(deviceId: $0.id, name: $0.name, rdp: false) },
      highPerformance: { [weak self] in self?.link?.openViewer(deviceId: $0.id, name: $0.name, rdp: true) },
      openApp: { url in NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) },
      openLobeHub: { [weak self] in self?.openLobeHub() },
      showAppsFolder: { NSWorkspace.shared.activateFileViewerSelecting([ProxyAppScan.defaultRoot]) }))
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
    connect(launching: true)
  }

  public func reopen() { window.show() }

  /// For a run without a helper (development screenshots): the list as given, on tab `tab`.
  public func show(devices: [HomeDevice]?, signedIn: Bool?, tab: Int = 0) {
    self.devices = devices
    self.signedIn = signedIn
    window.window.orderFront(nil)
    rebuild()
    window.select(tab: tab)
  }

  private func connect(launching: Bool) {
    if let path = socketPath(), let link = ViewerLinkClient(socketPath: (path as NSString).expandingTildeInPath) {
      attach(link)
      return
    }
    if launching, let host { HostLauncher.launch(host) }
    DispatchQueue.main.asyncAfter(deadline: .now() + (launching ? 0.5 : 2)) { [weak self] in self?.connect(launching: false) }
  }

  private func attach(_ link: ViewerLinkClient) {
    self.link = link
    link.onDevices = { [weak self] devices, signedIn, reason in
      DispatchQueue.main.async {
        guard let self else { return }
        if reason == "unavailable" {
          self.window.showUnavailable()
          return
        }
        self.devices = devices ?? self.devices
        self.signedIn = signedIn
        self.rebuild()
      }
    }
    link.onClose = { [weak self] in
      DispatchQueue.main.async {
        // LobeHub restarted its helper (an update, a relaunch): find the new one.
        self?.link = nil
        self?.connect(launching: false)
      }
    }
    link.subscribeHome()
  }

  private func rebuild() {
    let apps = ProxyAppScan.scan()
    let running = Set(NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier))
    let history = RemoteHistory.shared
    let model = HomeModel(devices: devices, signedIn: signedIn, apps: apps, running: running, recents: history.recents(),
                          thumbnail: { id in history.thumbnailURL(deviceId: id).flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil } })
    window.update(model)
  }

  private func openLobeHub() {
    guard let host else { return }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    NSWorkspace.shared.openApplication(at: host, configuration: configuration)
  }
}
