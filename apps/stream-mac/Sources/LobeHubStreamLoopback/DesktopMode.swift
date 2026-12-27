import Foundation
import StreamProtocol
import StreamPublisher

/// Reports input instead of moving this Mac's pointer: the test runs on someone's desktop.
private final class RecordingInput: PointerKeyboard, @unchecked Sendable {
  let global: Bool
  init(global: Bool) { self.global = global }
  func move(x: Double, y: Double) { report("move", x, y) }
  func button(_ button: InputMessage.Mouse.Button, down: Bool, x: Double, y: Double) { report(down ? "down" : "up", x, y) }
  func wheel(dx: Double, dy: Double, x: Double, y: Double) { report("wheel", x, y) }
  func key(_ keyCode: UInt16, down: Bool) { emit(["event": ["down": down, "keyCode": Int(keyCode), "type": "key-applied"]]) }
  func close() {}
  private func report(_ kind: String, _ x: Double, _ y: Double) {
    emit(["event": ["global": global, "kind": kind, "type": "pointer-applied", "x": x, "y": y]])
  }
}

/// The real DesktopPublisher. LOBEHUB_LOOPBACK_CONSENT=deny refuses the desktop, as the person at the
/// Mac would; anything else allows it and issues a credential.
func runDesktop(_ session: PublisherSession) -> ([String: Any]) -> Void {
  let deny = ProcessInfo.processInfo.environment["LOBEHUB_LOOPBACK_CONSENT"] == "deny"
  let publisher = DesktopPublisher(session: session, options: DesktopPublisherOptions(
    requestConsent: { viewerName, _ in
      emit(["event": ["type": "consent-asked", "viewerName": viewerName]])
      return deny ? ConsentAnswer(granted: false) : ConsentAnswer(granted: true, credential: "loopback-credential")
    },
    openInput: { global in RecordingInput(global: global) },
    onPublishing: { viewerName, source in
      emit(["event": ["kind": source?.kind ?? NSNull(), "name": source?.name ?? NSNull(), "type": "publishing",
                      "viewerName": viewerName]])
    }))
  keepAlive.append(publisher)
  emit(["event": ["screenRecording": ScreenCapture.hasScreenRecordingAccess, "type": "ready"]])
  return { _ in }
}
