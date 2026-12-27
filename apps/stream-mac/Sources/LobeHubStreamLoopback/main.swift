import Foundation
import StreamProtocol
import StreamPublisher

// Test tool for the interop test (apps/desktop .../native/__tests__/publisherInterop.integration.test.ts):
// a Swift PublisherSession whose signaling is JSON lines on stdin/stdout. It publishes a synthetic
// VideoToolbox picture and reports what reaches it as {"event": …} lines.

let output = NSLock()
func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
  output.withLock {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
  }
}

final class State: @unchecked Sendable {
  let lock = NSLock()
  var encoder: SyntheticEncoder?
  var forceKeyframe = true
  var reportedStats = false
}

let state = State()
if let level = ProcessInfo.processInfo.environment["LOBEHUB_RTC_LOG"].flatMap(Int32.init) { PublisherSession.log(level: level) }
// LOBEHUB_BIND_ADDRESS=127.0.0.1 keeps ICE on loopback, which the Application Firewall leaves alone.
guard let session = PublisherSession(iceServers: [], bindAddress: ProcessInfo.processInfo.environment["LOBEHUB_BIND_ADDRESS"]) else {
  FileHandle.standardError.write(Data("publisher session failed: \(PublisherSession.lastError)\n".utf8))
  exit(1)
}

func makeEncoder(_ codec: VideoCodec) -> SyntheticEncoder? {
  SyntheticEncoder(codec: codec) { frame in
    session.sendVideo(frame.data, codec: codec, paramSets: frame.key ? frame.paramSets : [], captureUs: frame.captureUs)
  }
}

func select(_ codec: VideoCodec) {
  session.useCodec(codec)
  state.lock.withLock {
    state.encoder = makeEncoder(codec)
    state.forceKeyframe = true
  }
  let encoder = state.lock.withLock { state.encoder }
  if let encoder {
    session.sendControl(.selected(.init(codec: codec == .h264 ? .h264 : .hevc, height: encoder.height,
                                        source: .display, width: encoder.width)))
  }
}

session.onLocalDescription = { sdp, type in emit(["signal": ["kind": "description", "sdp": sdp, "type": type]]) }
session.onLocalCandidate = { candidate, mid in emit(["signal": ["candidate": candidate, "kind": "candidate", "mid": mid]]) }
session.onState = { state in emit(["event": ["state": state, "type": "state"]]) }
session.onKeyframeRequest = {
  state.lock.withLock { state.forceKeyframe = true }
  emit(["event": ["type": "keyframe-request"]])
}
session.onControl = { message in
  if case let .hello(hello) = message { emit(["event": ["type": "hello", "viewerName": hello.viewerName]]) }
}
session.onInput = { message in emit(["event": ["s": message.sequence, "t": message.kind, "type": "input"]]) }
session.onStats = { _ in
  let first = state.lock.withLock { () -> Bool in defer { state.reportedStats = true }; return !state.reportedStats }
  if first { emit(["event": ["type": "stats"]]) }
}

select(.h264)
session.start()

let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "frames"))
timer.schedule(deadline: .now(), repeating: .milliseconds(33))
timer.setEventHandler {
  let (encoder, key) = state.lock.withLock { () -> (SyntheticEncoder?, Bool) in
    defer { state.forceKeyframe = false }
    return (state.encoder, state.forceKeyframe)
  }
  encoder?.encode(forceKeyframe: key)
}
timer.resume()

Thread.detachNewThread {
  while let line = readLine() {
    guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
    if let signal = object["signal"] as? [String: Any] {
      if signal["kind"] as? String == "description", let sdp = signal["sdp"] as? String, let type = signal["type"] as? String {
        session.setRemoteDescription(sdp: sdp, type: type)
      } else if let candidate = signal["candidate"] as? String, let mid = signal["mid"] as? String {
        session.addRemoteCandidate(candidate, mid: mid)
      }
    }
    if let command = object["command"] as? [String: Any], command["type"] as? String == "codec" {
      select(command["codec"] as? String == "h265" ? .h265 : .h264)
    }
  }
  // The test hung up.
  session.close()
  exit(0)
}

dispatchMain()
