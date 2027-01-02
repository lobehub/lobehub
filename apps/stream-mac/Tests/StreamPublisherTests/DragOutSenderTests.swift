import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

private final class Wire: @unchecked Sendable {
  let lock = NSLock()
  var frames: [(binary: Bool, data: Data)] = []
  func add(_ data: Data, _ binary: Bool) { lock.withLock { frames.append((binary, data)) } }
  var messages: [DragOutMessage] { lock.withLock { frames.filter { !$0.binary }.compactMap { DragOutMessage.parse($0.data) } } }
  var bytes: Int { lock.withLock { frames.filter(\.binary).reduce(0) { $0 + $1.data.count } } }
}

private final class FakeDrag: @unchecked Sendable {
  var count = 1
  var files: [URL] = []
  var cancelled = 0
  var drag: DragOutSender.Drag {
    .init(changeCount: { self.count }, files: { self.files }, cancel: { self.cancelled += 1 })
  }
}

private func folder() throws -> URL {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("drag-out-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: url.appendingPathComponent("Photos/2026"), withIntermediateDirectories: true)
  try Data(repeating: 1, count: 300 * 1024).write(to: url.appendingPathComponent("big.bin"))
  try Data("hi".utf8).write(to: url.appendingPathComponent("Photos/2026/a.txt"))
  return url
}

struct DragOutSenderTests {
  @Test func sendsWhatADragStartedDuringThePressCarriesAndCancelsIt() throws {
    let root = try folder()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = DispatchQueue(label: "test")
    let fake = FakeDrag(), wire = Wire()
    let sender = DragOutSender(queue: queue, drag: fake.drag, allowed: { true }, send: wire.add)
    sender.pressed(true)
    queue.sync {}
    fake.count = 2 // a drag began on this Mac
    fake.files = [root.appendingPathComponent("big.bin"), root.appendingPathComponent("Photos")]
    sender.onMessage(DragOutMessage.pull(id: 3).json)
    queue.sync {}
    #expect(fake.cancelled == 1)
    #expect(wire.messages.first == .pulled(id: 3, items: [.init(name: "big.bin", size: 300 * 1024, folder: false),
                                                           .init(name: "Photos", size: 2, folder: true)]))
    // No more than the window ahead of what the viewer wrote.
    #expect(wire.bytes == DragOutMessage.window)
    sender.onMessage(DragOutMessage.ack(id: 3, received: DragOutMessage.window).json)
    queue.sync {}
    #expect(wire.bytes == 300 * 1024 + 2)
    #expect(Array(wire.messages.dropFirst()) == [
      .file(id: 3, path: "big.bin", size: 300 * 1024, folder: false),
      .file(id: 3, path: "Photos", size: 0, folder: true),
      .file(id: 3, path: "Photos/2026", size: 0, folder: true),
      .file(id: 3, path: "Photos/2026/a.txt", size: 2, folder: false),
      .done(id: 3, copied: true, error: nil),
    ])
  }

  @Test func answersNoFilesWithoutADragOfThisPressOrConsent() {
    let queue = DispatchQueue(label: "test")
    let fake = FakeDrag(), wire = Wire()
    var allowed = true
    let sender = DragOutSender(queue: queue, drag: fake.drag, allowed: { allowed }, send: wire.add)
    fake.files = [URL(fileURLWithPath: "/tmp")]
    // The drag pasteboard still holds an earlier drag: nothing started since the press.
    sender.pressed(true)
    sender.onMessage(DragOutMessage.pull(id: 1).json)
    queue.sync {}
    fake.count = 2
    allowed = false
    sender.onMessage(DragOutMessage.pull(id: 2).json)
    queue.sync {}
    #expect(wire.messages == [.pulled(id: 1, items: []), .pulled(id: 2, items: [])])
    #expect(fake.cancelled == 0)
  }
}
