import CoreGraphics
import Foundation
import Testing
@testable import StreamPublisher

private final class Updates: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [FileTransferUpdate] = []
  func add(_ u: FileTransferUpdate) { lock.withLock { items.append(u) } }
  var all: [FileTransferUpdate] { lock.withLock { items } }
}

/// The viewer's sender and the streamed Mac's receiver over a channel played in memory.
private func pair(allowed: Bool = true, place: (@Sendable ([URL], (x: Double, y: Double), Int?) async -> DropOutcome)? = nil)
  -> (FileSender, URL, Updates, DispatchQueue) {
  let queue = DispatchQueue(label: "test.files")
  let downloads = FileManager.default.temporaryDirectory.appendingPathComponent("lh-dl-\(UUID().uuidString.prefix(6))")
  try? FileManager.default.createDirectory(at: downloads, withIntermediateDirectories: true)
  let updates = Updates()
  final class Ref: @unchecked Sendable { var sender: FileSender? }
  let ref = Ref()
  let receiver = FileReceiver(directory: downloads, allowed: { allowed }, maxBytes: { nil }, place: place, reveal: { _ in },
                              send: { data in queue.async { ref.sender?.onMessage(data, binary: false) } })
  let sender = FileSender(queue: queue, available: { true }) { data, binary in receiver.onMessage(data, binary: binary) }
  sender.onUpdate = { updates.add($0) }
  ref.sender = sender
  return (sender, downloads, updates, queue)
}

private func file(_ name: String, bytes: Int) -> URL {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("lh-src-\(UUID().uuidString.prefix(6))").appendingPathComponent(name)
  try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  var data = Data(count: bytes)
  for i in 0..<bytes { data[i] = UInt8(truncatingIfNeeded: i * 31) }
  try? data.write(to: url)
  return url
}

private func eventually(_ seconds: Double, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(20))
  }
}

@Test func filesLargerThanTheWindowArriveByteForByteInOrder() async throws {
  let (sender, downloads, updates, queue) = pair()
  let big = file("big.bin", bytes: 1_000_000), small = file("small.txt", bytes: 10)
  queue.sync { sender.add(id: 1, url: big); sender.add(id: 2, url: small) }
  try await eventually(10) { updates.all.filter { if case .done = $0 { true } else { false } }.count == 2 }
  #expect(try Data(contentsOf: downloads.appendingPathComponent("big.bin")) == Data(contentsOf: big))
  #expect(try Data(contentsOf: downloads.appendingPathComponent("small.txt")) == Data(contentsOf: small))
  let done = updates.all.compactMap { if case let .done(id, savedAs, _) = $0 { "\(id):\(savedAs)" } else { nil } }
  #expect(done == ["1:big.bin", "2:small.txt"])
}

@Test func aFolderOrARefusalFailsWithItsReason() async throws {
  let (sender, _, updates, queue) = pair(allowed: false)
  let folder = file("x", bytes: 1).deletingLastPathComponent()
  queue.sync { sender.add(id: 1, url: folder); sender.add(id: 2, url: file("a.txt", bytes: 3)) }
  try await eventually(5) { updates.all.count >= 2 }
  #expect(updates.all.contains(.failed(id: 1, reason: "folder", message: nil)))
  #expect(updates.all.contains { if case .failed(2, "not_allowed", _) = $0 { true } else { false } })
}

@Test func aDroppedBatchIsPlacedOnceAllItsFilesArrived() async throws {
  final class Placed: @unchecked Sendable { var names: [String] = []; var point: (Double, Double)? }
  let placed = Placed()
  let (sender, _, updates, queue) = pair(place: { urls, point, _ in
    placed.names = urls.map(\.lastPathComponent); placed.point = (point.x, point.y)
    return DropOutcome(dropped: true, app: "Finder")
  })
  queue.sync {
    sender.add(id: 1, url: file("one.txt", bytes: 5), batch: 7)
    sender.add(id: 2, url: file("two.txt", bytes: 5), batch: 7)
    sender.place(batch: 7, x: 0.25, y: 0.75)
  }
  try await eventually(5) { updates.all.contains(.done(id: 2, savedAs: "two.txt", placedIn: "Finder")) }
  #expect(placed.names == ["one.txt", "two.txt"])
  #expect(placed.point?.0 == 0.25 && placed.point?.1 == 0.75)
}

@Test func filesDroppedOnAWindowOfTheirOwnAreForThatWindow() async throws {
  final class Placed: @unchecked Sendable { var windowId: Int?? }
  let placed = Placed()
  let (sender, _, updates, queue) = pair(place: { _, _, windowId in
    placed.windowId = windowId
    return DropOutcome(dropped: true, app: "TextEdit")
  })
  queue.sync {
    sender.add(id: 1, url: file("note.txt", bytes: 5), batch: 3)
    sender.place(batch: 3, x: 0.5, y: 0.5, windowId: 4242)
  }
  try await eventually(5) { updates.all.contains(.done(id: 1, savedAs: "note.txt", placedIn: "TextEdit")) }
  #expect(placed.windowId == .some(4242))
  #expect(ViewerFileMessage.parse(#"{"t":"place","batch":1,"x":0.5,"y":0.5,"windowId":0}"#) == nil)
}

@Test func aDropOnAWindowLandsWhereThatWindowIsOnlyWhileItIsStreamed() {
  let access = Access()
  let frame = CGRect(x: 2000, y: 40, width: 480, height: 320)
  let frames: (UInt32) -> CGRect? = { $0 == 7 ? frame : nil }
  #expect(DesktopPublisher.dropFrame(windowId: 7, access: access, frameOf: frames) == nil)
  access.streamedWindows = [7]
  #expect(DesktopPublisher.dropFrame(windowId: 7, access: access, frameOf: frames) == frame)
  // The selected source's, for a viewer that may control it only.
  #expect(DesktopPublisher.dropFrame(windowId: nil, access: access, frameOf: frames) == nil)
  access.update(desktopAllowed: true, active: (.display, false), link: nil)
  #expect(DesktopPublisher.dropFrame(windowId: nil, access: access, frameOf: frames) == nil)
  access.update(desktopAllowed: true, active: (.display, true), link: nil)
  #expect(DesktopPublisher.dropFrame(windowId: nil, access: access, frameOf: frames) != nil)
}

@Test func cancellingTheFileUnderWayLeavesNothingBehind() async throws {
  let (sender, downloads, updates, queue) = pair()
  let big = file("cancelled.bin", bytes: 4_000_000)
  // Offered, and cancelled before the Mac's accept comes back: in memory a whole file takes no time.
  queue.sync {
    sender.add(id: 1, url: big)
    sender.cancel(id: 1)
  }
  try await eventually(5) { updates.all.contains(.failed(id: 1, reason: "cancelled", message: nil)) }
  try await Task.sleep(for: .milliseconds(200))
  let left = try FileManager.default.contentsOfDirectory(atPath: downloads.path)
  #expect(left.isEmpty)
}
