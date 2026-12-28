import Foundation
import StreamProtocol
import StreamPublisher

/// Reports input instead of moving this Mac's pointer: the test runs on someone's desktop.
final class RecordingInput: PointerKeyboard, @unchecked Sendable {
  let global: Bool
  init(global: Bool) { self.global = global }
  func move(x: Double, y: Double) { report("move", x, y) }
  func button(_ button: InputMessage.Mouse.Button, down: Bool, x: Double, y: Double) { report(down ? "down" : "up", x, y) }
  func wheel(dx: Double, dy: Double, x: Double, y: Double, phase: InputMessage.Wheel.Phase?, momentum: InputMessage.Wheel.Momentum?) {
    report("wheel", x, y)
  }
  func gesture(_ gesture: InputMessage.Gesture, x: Double, y: Double) { report(gesture.kind.rawValue, x, y) }
  func key(_ keyCode: UInt16, down: Bool) { emit(["event": ["down": down, "keyCode": Int(keyCode), "type": "key-applied"]]) }
  func close() {}
  private func report(_ kind: String, _ x: Double, _ y: Double) {
    emit(["event": ["global": global, "kind": kind, "type": "pointer-applied", "x": x, "y": y]])
  }
}

/// The real DesktopPublisher. LOBEHUB_LOOPBACK_CONSENT=deny refuses the desktop, as the person at the
/// Mac would; anything else allows it and issues a credential.
func runDesktop(_ session: PublisherSession) -> ([String: Any]) -> Void {
  let environment = ProcessInfo.processInfo.environment
  let deny = environment["LOBEHUB_LOOPBACK_CONSENT"] == "deny"
  var options = DesktopPublisherOptions(
    requestConsent: { viewerName, _ in
      emit(["event": ["type": "consent-asked", "viewerName": viewerName]])
      return deny ? ConsentAnswer(granted: false) : ConsentAnswer(granted: true, credential: "loopback-credential")
    },
    openInput: { global in RecordingInput(global: global) },
    onPublishing: { viewerName, source in
      emit(["event": ["kind": source?.kind ?? NSNull(), "name": source?.name ?? NSNull(), "type": "publishing",
                      "viewerName": viewerName]])
    })
  // Never this Mac's own clipboard, Downloads or pointer: the test runs on someone's desktop.
  options.pasteboard = MacPasteboard(name: environment["LOBEHUB_LOOPBACK_PASTEBOARD"] ?? "com.lobehub.stream.loopback.\(getpid())")
  if let downloads = environment["LOBEHUB_LOOPBACK_DOWNLOADS"] { options.downloads = URL(fileURLWithPath: downloads) }
  options.place = { files, point in
    emit(["event": ["files": files.map(\.lastPathComponent), "type": "placed", "x": point.x, "y": point.y]])
    return DropOutcome(dropped: true, app: "Recorder")
  }
  options.reveal = { file in emit(["event": ["file": file.lastPathComponent, "type": "revealed"]]) }
  options.relayFileBytes = environment["LOBEHUB_LOOPBACK_RELAY_FILE_BYTES"].flatMap(Int.init)
  let publisher = DesktopPublisher(session: session, options: options)
  keepAlive.append(publisher)
  emit(["event": ["screenRecording": ScreenCapture.hasScreenRecordingAccess, "type": "ready"]])
  // {"command": {"type": "copy", "text": …}}: something copied on the streamed Mac.
  return { [pasteboard = options.pasteboard] command in
    guard command["type"] as? String == "copy", let text = command["text"] as? String else { return }
    try? pasteboard.write(ClipboardContent(bytes: Data(text.utf8), mime: .text))
    emit(["event": ["type": "copied"]])
  }
}
