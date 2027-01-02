import Foundation
import StreamGateway
import StreamHelper
import StreamLink
import StreamPublisher

/// --local-pair split over two Macs, for watching the viewer app against another Mac without a
/// gateway: each side's stream signals are {"signal": StreamSignal} lines on stdout and the other
/// side's arrive the same way on stdin (a script relays them, e.g. over ssh).
///   --pair-viewer <dir>   the viewing helper, serving <dir>/viewer.sock; open device "self"
///   --pair-publisher      the publishing helper for this Mac's desktop, input recorded, not injected
func runPair(viewer dir: String?) -> Never {
  func delivery(_ signal: StreamSignal, kind: String? = nil, from: String, ice: Bool = false) -> StreamSignalDelivery {
    var object: [String: Any] = ["kind": kind ?? signal.kind, "sessionId": signal.sessionId, "fromDeviceId": from]
    if let payload = signal.payload, let data = try? JSONEncoder().encode(payload) { object["payload"] = try? JSONSerialization.jsonObject(with: data) }
    if ice { object["iceServers"] = [[String: Any]]() }
    return try! JSONDecoder().decode(StreamSignalDelivery.self, from: JSONSerialization.data(withJSONObject: object))
  }
  func out(_ signal: StreamSignal) {
    guard let data = try? JSONEncoder().encode(signal), let object = try? JSONSerialization.jsonObject(with: data) else { return }
    emit(["signal": object])
  }
  func readSignals(_ handle: @escaping (StreamSignal) -> Void) {
    Thread.detachNewThread {
      while let line = readLine() {
        guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
              let signal = object["signal"], let data = try? JSONSerialization.data(withJSONObject: signal),
              let decoded = try? JSONDecoder().decode(StreamSignal.self, from: data) else { continue }
        handle(decoded)
      }
      exit(0)
    }
  }
  let bind = environment["LOBEHUB_BIND_ADDRESS"]
  if let dir {
    final class Box: @unchecked Sendable { var viewers: HelperViewers! }
    let box = Box()
    let viewers = HelperViewers(send: { signal in
      out(signal)
      if signal.kind == "open" { box.viewers.handle(delivery(signal, kind: "ice_servers", from: signal.targetDeviceId, ice: true)) }
    })
    box.viewers = viewers
    viewers.bindAddress = bind
    viewers.log = { emit(["event": ["type": "log", "line": $0]]) }
    readSignals { viewers.handle(delivery($0, from: "self")) }
    do {
      let server = try FrameServer(path: dir + "/viewer.sock", queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
      emit(["event": ["type": "listening", "socket": dir + "/viewer.sock"]])
      withExtendedLifetime(server) { dispatchMain() }
    } catch {
      emit(["event": ["type": "failed", "error": "\(error)"]])
      exit(1)
    }
  }
  let sessions = HelperSessions(send: { out($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { (_: String, _: String?) in ConsentAnswer(granted: true) },
                            openInput: { (global: Bool) -> PointerKeyboard in
                              // LOBEHUB_LOOPBACK_INPUT=system: the viewer drives this Mac, as LobeHub Stream lets it.
                              ProcessInfo.processInfo.environment["LOBEHUB_LOOPBACK_INPUT"] == "system"
                                ? SystemInput(globalPoints: global) : RecordingInput(global: global)
                            })
  })
  sessions.requestConsent = { (_: String, _: String, _: String?, _: ConsentIdentity, _: @escaping @Sendable () -> Void) in
    ConsentResult(granted: true, credential: nil)
  }
  sessions.bindAddress = bind
  sessions.log = { emit(["event": ["type": "log", "line": $0]]) }
  readSignals { signal in sessions.handle(delivery(signal, from: "viewer", ice: signal.kind == "open")) }
  emit(["event": ["type": "ready"]])
  withExtendedLifetime(sessions) { dispatchMain() }
}
