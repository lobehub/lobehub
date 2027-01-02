import AppKit
import Network

/// Whether this Mac is on a network, and a call on the main queue when it may be back: its network
/// returned, or it woke from sleep.
final class NetworkWatch {
  private(set) var online = true
  var onBack: (() -> Void)?
  private let monitor = NWPathMonitor()
  private var wake: NSObjectProtocol?

  init() {
    monitor.pathUpdateHandler = { [weak self] path in
      let online = path.status == .satisfied
      DispatchQueue.main.async {
        guard let self else { return }
        let back = online && !self.online
        self.online = online
        if back { self.onBack?() }
      }
    }
    monitor.start(queue: DispatchQueue(label: "lobehub.remote.network"))
    wake = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil,
                                                             queue: .main) { [weak self] _ in self?.onBack?() }
  }

  func stop() {
    monitor.cancel()
    if let wake { NSWorkspace.shared.notificationCenter.removeObserver(wake) }
    wake = nil
    onBack = nil
  }

  deinit { stop() }
}
