import Foundation
import StreamGateway
import StreamHelper
import StreamLink
import StreamPublisher

/// --local-pair <dir>: a viewing and a publishing helper in one process with Device Gateway played in
/// between, serving <dir>/viewer.sock: a viewer app opening device "self" streams this Mac's own
/// desktop. For trying the viewer app on one Mac without a gateway or the local network.
func runLocalPair(_ dir: String) -> Never {
  final class Relay: @unchecked Sendable {
    var viewers: HelperViewers!
    var sessions: HelperSessions!
    func delivery(_ signal: StreamSignal, kind: String? = nil, from: String, ice: Bool = false) -> StreamSignalDelivery {
      var object: [String: Any] = ["kind": kind ?? signal.kind, "sessionId": signal.sessionId, "fromDeviceId": from]
      if let payload = signal.payload, let data = try? JSONEncoder().encode(payload) { object["payload"] = try? JSONSerialization.jsonObject(with: data) }
      if ice { object["iceServers"] = [[String: Any]]() }
      return try! JSONDecoder().decode(StreamSignalDelivery.self, from: JSONSerialization.data(withJSONObject: object))
    }
    func fromViewer(_ s: StreamSignal) {
      emit(["event": ["type": "viewer-signal", "kind": s.kind]])
      if s.kind == "open" {
        sessions.handle(delivery(s, from: "viewer", ice: true))
        viewers.handle(delivery(s, kind: "ice_servers", from: s.targetDeviceId, ice: true))
      } else {
        sessions.handle(delivery(s, from: "viewer"))
      }
    }
    func fromPublisher(_ s: StreamSignal) { viewers.handle(delivery(s, from: "self")) }
  }
  let relay = Relay()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    // Input is recorded, never injected: the viewer would drive this same Mac.
    DesktopPublisherOptions(requestConsent: { (_: String, _: String?) in ConsentAnswer(granted: true) },
                            openInput: { (global: Bool) in RecordingInput(global: global) })
  })
  sessions.requestConsent = { (_: String, _: String, _: String?, _: ConsentIdentity, _: @escaping @Sendable () -> Void) in
    ConsentResult(granted: true, credential: nil)
  }
  let bind = environment["LOBEHUB_BIND_ADDRESS"] ?? "127.0.0.1"
  viewers.bindAddress = bind
  sessions.bindAddress = bind
  viewers.log = { emit(["event": ["type": "log", "line": $0]]) }
  sessions.log = { emit(["event": ["type": "log", "line": $0]]) }
  relay.viewers = viewers
  relay.sessions = sessions
  do {
    let server = try FrameServer(path: dir + "/viewer.sock", queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
    emit(["event": ["type": "listening", "socket": dir + "/viewer.sock"]])
    withExtendedLifetime(server) { dispatchMain() }
  } catch {
    emit(["event": ["type": "failed", "error": "\(error)"]])
    exit(1)
  }
}
