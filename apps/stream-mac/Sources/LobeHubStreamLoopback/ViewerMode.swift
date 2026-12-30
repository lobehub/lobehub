import Foundation
import StreamProtocol
import StreamViewer

/// --viewer: a Swift ViewerSession answering the publisher on the other end of stdin/stdout
/// (nativeViewerInterop.integration.test.ts). Reports what it receives; never returns.
func runViewer() -> Never {
  guard let viewer = ViewerSession(iceServers: [], bindAddress: environment["LOBEHUB_BIND_ADDRESS"]) else {
    FileHandle.standardError.write(Data("viewer session failed\n".utf8))
    exit(1)
  }
  viewer.onLocalDescription = { sdp, type in emit(["signal": ["kind": "description", "sdp": sdp, "type": type]]) }
  viewer.onLocalCandidate = { candidate, mid in emit(["signal": ["candidate": candidate, "kind": "candidate", "mid": mid]]) }
  viewer.onState = { emit(["event": ["state": $0, "type": "state"]]) }
  viewer.onControlOpen = { emit(["event": ["type": "control-open"]]) }
  viewer.onControl = { message in
    let json = (try? JSONSerialization.jsonObject(with: StreamProtocol.encode(message))) ?? [:]
    emit(["event": ["type": "control", "message": json]])
  }
  viewer.onAccessUnit = { received in
    let unit = received.unit
    let types = unit.nalUnits.map { nal -> Int in
      let first = nal[nal.startIndex]
      return Int(received.codec == .h264 ? first & 0x1f : (first >> 1) & 0x3f)
    }
    emit(["event": ["type": "unit", "codec": received.codec.rawValue, "key": unit.key, "nalTypes": types,
                    "size": unit.nalUnits.reduce(0) { $0 + $1.count }]])
  }
  viewer.onAudio = { data, _ in emit(["event": ["type": "audio", "size": data.count]]) }
  viewer.onClipboard = { data, binary in emit(["event": ["type": "clipboard", "binary": binary, "size": data.count]]) }

  Thread.detachNewThread {
    while let line = readLine() {
      guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
      if let signal = object["signal"] as? [String: Any] {
        if signal["kind"] as? String == "description", let sdp = signal["sdp"] as? String, let type = signal["type"] as? String {
          viewer.setRemoteDescription(sdp: sdp, type: type)
        } else if let candidate = signal["candidate"] as? String, let mid = signal["mid"] as? String {
          viewer.addRemoteCandidate(candidate, mid: mid)
        }
      }
      guard let command = object["command"] as? [String: Any], let type = command["type"] as? String else { continue }
      let message = (command["message"]).flatMap { try? JSONSerialization.data(withJSONObject: $0) }
      switch type {
      case "control": if let message, let parsed = StreamProtocol.parseControl(message) { viewer.sendControl(parsed) }
      case "input": if let message, let parsed = try? JSONDecoder().decode(InputMessage.self, from: message) { viewer.sendInput(parsed) }
      case "keyframe": viewer.requestKeyframe()
      case "rtt": emit(["event": ["type": "rtt", "ms": viewer.rttMs]])
      default: break
      }
    }
    viewer.close()
    exit(0)
  }
  dispatchMain()
}
