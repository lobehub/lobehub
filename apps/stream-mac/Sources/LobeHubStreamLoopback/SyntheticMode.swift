import Foundation
import StreamProtocol
import StreamPublisher

private final class State: @unchecked Sendable {
  let lock = NSLock()
  var encoder: SyntheticEncoder?
  var forceKeyframe = true
  var reportedStats = false
}

/// Publishes a synthetic picture; {"command": {"type": "codec", "codec": "h265"}} switches codec.
func runSynthetic(_ session: PublisherSession) -> ([String: Any]) -> Void {
  let state = State()

  func select(_ codec: VideoCodec) {
    session.useCodec(codec)
    let encoder = SyntheticEncoder(codec: codec) { frame in
      session.sendVideo(frame.data, codec: codec, paramSets: frame.key ? frame.paramSets : [], captureUs: frame.captureUs)
    }
    state.lock.withLock {
      state.encoder = encoder
      state.forceKeyframe = true
    }
    if let encoder {
      session.sendControl(.selected(.init(codec: codec == .h264 ? .h264 : .hevc, height: encoder.height,
                                          source: .display, width: encoder.width)))
    }
  }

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
  keepAlive.append(timer)

  return { command in
    if command["type"] as? String == "codec" { select(command["codec"] as? String == "h265" ? .h265 : .h264) }
  }
}

/// Objects the tool holds for its lifetime.
nonisolated(unsafe) var keepAlive: [AnyObject] = []
