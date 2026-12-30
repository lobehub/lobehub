import Foundation
import MacMediaFacade
import StreamProtocol

/// host/cursorWatch.ts: polls the system cursor and tells the viewer when its shape changes, with
/// the picture only the first time a shape is sent. Runs on the caller's queue.
final class CursorWatch {
  private static let pollMs = 50
  private let queue: DispatchQueue
  private let read: (String?) -> LHCursorShape?
  private let send: (ControlMessage) -> Void
  private var timer: DispatchSourceTimer?
  private var current: String?
  private var sourceWidth = 0.0
  private var sent = Set<String>()

  init(queue: DispatchQueue, read: @escaping (String?) -> LHCursorShape? = { LHCursorShape.current(knowing: $0) },
       send: @escaping (ControlMessage) -> Void) {
    self.queue = queue; self.read = read; self.send = send
  }

  /// `sourceWidth`: points across what is streamed, which the viewer scales the cursor by.
  func watch(sourceWidth: Double) {
    self.sourceWidth = sourceWidth
    current = nil
    check()
    guard timer == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + .milliseconds(Self.pollMs), repeating: .milliseconds(Self.pollMs))
    timer.setEventHandler { [weak self] in self?.check() }
    timer.resume()
    self.timer = timer
  }

  func stop() {
    timer?.cancel()
    timer = nil
    current = nil
  }

  private func check() {
    guard let shape = read(current), shape.shapeHash != current else { return }
    current = shape.shapeHash
    let known = sent.contains(shape.shapeHash)
    sent.insert(shape.shapeHash)
    let png = !known && !shape.png.isEmpty ? shape.png.base64EncodedString() : nil
    send(.cursor(.init(height: shape.height, hotX: shape.hotX, hotY: shape.hotY, id: shape.shapeHash, png: png,
                       sourceWidth: sourceWidth, width: shape.width)))
  }
}
