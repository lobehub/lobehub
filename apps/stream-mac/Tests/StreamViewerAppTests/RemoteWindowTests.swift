import AppKit
import StreamLink
import Testing
@testable import StreamViewerApp

@MainActor @Test(.serialized, arguments: [true, false])
func remoteWindowClose(localClose: Bool) async throws {
  let app = NSApplication.shared
  let menu = app.mainMenu, windows = app.windowsMenu
  defer { app.mainMenu = menu; app.windowsMenu = windows }

  let path = "/tmp/lh-viewer-\(UUID().uuidString).sock"
  let server = try FrameServer(path: path, queue: .main, admit: { _ in true }) { $0.close() }
  defer { server.close() }
  let link = try #require(ViewerLinkClient(socketPath: path))
  var ends: [String?] = []
  weak var window: NSWindow?
  // The app delegate outlives the window's close event and the link's queued callbacks.
  let remote = autoreleasepool {
    let remote = RemoteWindow(link: link, deviceId: "test", name: "Test", relayOnly: false)
    window = remote.window
    remote.onEnded = { ends.append($0) }
    if localClose {
      link.onState?("ended", "peer_closed")
      remote.window.close()
    } else {
      link.close()
    }
    return remote
  }
  await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
  if localClose {
    #expect(ends.isEmpty)
    withExtendedLifetime(remote) { #expect(window != nil) }
  } else {
    #expect(ends == ["helper_gone"])
    remote.window.close()
  }
}
