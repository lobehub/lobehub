import AppKit
import StreamViewerApp

// The viewer app for one remote Mac (design "代理 app"): opens it through the native helper's viewer
// link and shows its desktop. A generated copy carries its Mac in Info.plist (LHRemoteDeviceId,
// LHRemoteName, LHViewerSocket); for development the same come as --device, --name, --socket.

func setting(_ flag: String, _ key: String) -> String? {
  if let index = CommandLine.arguments.firstIndex(of: flag), index + 1 < CommandLine.arguments.count {
    return CommandLine.arguments[index + 1]
  }
  return Bundle.main.object(forInfoDictionaryKey: key) as? String
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  var remote: RemoteWindow?

  func applicationDidFinishLaunching(_ notification: Notification) {
    guard let deviceId = setting("--device", "LHRemoteDeviceId"), let socket = setting("--socket", "LHViewerSocket") else {
      fail("This viewer does not know which Mac to open.")
      return
    }
    guard let link = ViewerLinkClient(socketPath: (socket as NSString).expandingTildeInPath) else {
      fail("LobeHub is not running its streaming helper.")
      return
    }
    let remote = RemoteWindow(link: link, deviceId: deviceId, name: setting("--name", "LHRemoteName") ?? deviceId,
                              relayOnly: CommandLine.arguments.contains("--relay-only"))
    self.remote = remote
    remote.start()
    NSApp.activate()
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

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
