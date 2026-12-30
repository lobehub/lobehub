import AppKit
import Foundation

/// A viewer app opened from the Dock or Spotlight while LobeHub is not running (design "代理 app"):
/// LobeHub starts in the background, which starts the streaming helper, and the viewer waits for it.
public enum HostLauncher {
  public static func connect<Link>(_ connect: () -> Link?, launch: () -> Void, attempts: Int = 80,
                                   wait: (TimeInterval) -> Void = { Thread.sleep(forTimeInterval: $0) }) -> Link? {
    if let link = connect() { return link }
    launch()
    for _ in 0..<attempts {
      wait(0.25)
      if let link = connect() { return link }
    }
    return nil
  }

  /// Starts LobeHub without bringing it to the front.
  public static func launch(_ app: URL) {
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = false
    configuration.hides = true
    NSWorkspace.shared.openApplication(at: app, configuration: configuration)
  }
}
