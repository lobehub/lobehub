import Foundation
import StreamLink
import StreamProtocol

// --pop-out <viewer.sock> <deviceId> <macName> <bundleId>…: joins the session a viewer app has open
// on the helper's viewer socket, the way the whole-screen viewer's Pop Out menu does, and pops out
// the first window of each app; then resizes the first one, closes the last one through the window
// controls, reporting what the other Mac says as {"event": …} lines. (Put Back is pressed on the
// fusion window by the script.) Signed by the helper's
// team it is admitted like the app. Ends when stdin closes.

func runPopOut(_ arguments: [String]) -> Never {
  guard arguments.count >= 4 else {
    emit(["event": ["type": "error", "message": "--pop-out <viewer.sock> <deviceId> <macName> <bundleId>…"]])
    exit(2)
  }
  let (path, deviceId, macName, bundles) = (arguments[0], arguments[1], arguments[2], Array(arguments[3...]))
  guard let link = FrameSocket.connect(path: path, queue: DispatchQueue(label: "pop-out")) else {
    emit(["event": ["type": "error", "message": "no viewer socket at \(path)"]])
    exit(1)
  }
  func control(_ json: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: json) else { return }
    link.send(ViewerLinkMessage(type: "control", message: JSONObject(data)).frame())
  }
  let state = PopOutState()
  link.onFrame = { frame in
    guard case let .message(data) = frame, let message = try? JSONDecoder().decode(ViewerLinkMessage.self, from: data) else { return }
    if message.type == "control-open", state.markOpen() { control(["type": "list-windows"]) }
    guard message.type == "control", let body = message.message?.data, let parsed = StreamProtocol.parseControl(body) else { return }
    switch parsed {
    case let .windows(list):
      guard state.markListed() else { return }
      var popped: [Int] = []
      for bundle in bundles {
        guard let window = list.windows.first(where: { $0.bundleId == bundle }) else {
          emit(["event": ["type": "missing", "bundleId": bundle]])
          continue
        }
        link.send(ViewerLinkMessage(type: "pop-out", windowId: window.id, bundleId: bundle, appName: window.app, name: macName).frame())
        emit(["event": ["type": "popped", "bundleId": bundle, "windowId": window.id, "title": window.title]])
        popped.append(window.id)
      }
      state.set(popped)
      // Give the proxies time to open their windows, then use the window controls.
      DispatchQueue.global().asyncAfter(deadline: .now() + 12) {
        if let first = popped.first { control(["type": "resize-window", "windowId": first, "width": 700, "height": 460]) }
        emit(["event": ["type": "asked-resize"]])
      }
      DispatchQueue.global().asyncAfter(deadline: .now() + 20) {
        if popped.count > 1, let last = popped.last { control(["type": "window-action", "windowId": last, "action": "close"]) }
        emit(["event": ["type": "asked-close"]])
      }
    case let .windowFrame(change) where state.watched(change.windowId):
      emit(["event": ["type": "window-frame", "windowId": change.windowId, "width": change.frame.width, "height": change.frame.height]])
    case let .windowClosed(ref) where state.watched(ref.windowId):
      emit(["event": ["type": "window-closed", "windowId": ref.windowId]])
    case let .windowPlacement(placement):
      emit(["event": ["type": "window-placement", "mode": placement.mode.rawValue]])
    case let .windowOpened(opened):
      emit(["event": ["type": "window-opened", "windowId": opened.window.id, "bundleId": opened.window.bundleId ?? "",
                      "parentId": opened.parentId ?? 0]])
    case let .peerActivity(activity):
      emit(["event": ["type": "peer-activity", "active": activity.active]])
    case let .appAudio(audio):
      emit(["event": ["type": "app-audio", "bundleId": audio.bundleId, "ssrc": audio.ssrc]])
    default: break
    }
  }
  link.onClose = { emit(["event": ["type": "link-closed"]]); exit(0) }
  link.start()
  link.send(ViewerLinkMessage(type: "open", deviceId: deviceId, main: false).frame())
  while readLine() != nil {}
  link.close()
  exit(0)
}

private final class PopOutState: @unchecked Sendable {
  private let lock = NSLock()
  private var open = false, listed = false
  private var windows: Set<Int> = []
  func markOpen() -> Bool { lock.withLock { defer { open = true }; return !open } }
  func markListed() -> Bool { lock.withLock { defer { listed = true }; return !listed } }
  func set(_ ids: [Int]) { lock.withLock { windows = Set(ids) } }
  func watched(_ id: Int) -> Bool { lock.withLock { windows.contains(id) } }
}
