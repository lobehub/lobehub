import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

/// A Mac clipboard in memory: a change count that grows on every write, whoever writes.
private final class MemoryPasteboard: ClipboardBackend, SyncPasteboard, @unchecked Sendable {
  private let lock = NSLock()
  private var content: ClipboardContent?
  private var count = 0
  var silent = true
  var changeCount: Int { lock.withLock { count } }
  var readsSilently: Bool { lock.withLock { silent } }
  func read() throws -> ClipboardContent? { lock.withLock { content } }
  func readSyncable() -> ClipboardContent? { lock.withLock { content } }
  func write(_ next: ClipboardContent) throws { lock.withLock { content = next; count += 1 } }
  func writeSynced(_ next: ClipboardContent) throws { try write(next) }
  /// The person at this Mac copied `text`.
  func copy(_ text: String) { try? write(.init(bytes: Data(text.utf8), mime: .text)) }
  var text: String? { lock.withLock { content.flatMap { String(data: $0.bytes, encoding: .utf8) } } }
}

/// The viewer (here) and the streamed Mac (there) wired through the clipboard channel on one queue.
private final class Pair: @unchecked Sendable {
  let queue = DispatchQueue(label: "test.clipboard")
  let here = MemoryPasteboard(), there = MemoryPasteboard()
  var client: ClipboardClient!
  var server: ClipboardServer!
  var sync: ViewerClipboardSync!
  var failures: [ClipboardSyncFailure] = []
  var desktopShown = true

  init() {
    queue.sync {
      var serverRef: ClipboardServer?
      client = ClipboardClient(queue: queue) { [weak self] wire in self?.queue.async { serverRef?.onMessage(wire.data, binary: wire.binary) } }
      let publisherSync = PublisherClipboardSync(queue: queue, allowed: { [weak self] in self?.desktopShown ?? false }, pasteboard: there) { [weak self] wire in
        self?.queue.async { self?.client.onMessage(wire.data, binary: wire.binary) }
      }
      server = ClipboardServer(backend: { [weak self] in self?.desktopShown == true ? self?.there : nil },
                               send: { [weak self] wire in self?.queue.async { self?.client.onMessage(wire.data, binary: wire.binary) } },
                               sync: publisherSync)
      serverRef = server
      sync = ViewerClipboardSync(client: client, pasteboard: here, readForPaste: { [here] in try? here.read() })
      sync.onFailed = { [weak self] reason, _ in self?.failures.append(reason) }
    }
  }

  func on(_ body: @escaping (Pair) -> Void) { queue.sync { body(self) } }
}

private func settle(_ ms: Int = 400) async throws { try await Task.sleep(for: .milliseconds(ms)) }

@Test func enteringBringsWhatWasCopiedHereAlongOnce() async throws {
  let pair = Pair()
  pair.here.copy("from here")
  pair.on { $0.sync.setActive(true) }
  try await eventually(3) { pair.there.text == "from here" }
  let count = pair.there.changeCount
  pair.on { $0.sync.setActive(false) }
  pair.on { $0.sync.setActive(true) }
  try await settle()
  #expect(pair.there.changeCount == count) // nothing new copied here: not sent again
}

@Test func whatIsCopiedThereComesBackAndIsNotSentBack() async throws {
  let pair = Pair()
  pair.on { $0.sync.setActive(true) }
  try await settle()
  pair.there.copy("from there")
  try await eventually(3) { pair.here.text == "from there" }
  let count = pair.there.changeCount
  pair.on { $0.sync.setActive(false) }
  pair.on { $0.sync.setActive(true) }
  try await settle()
  #expect(pair.there.changeCount == count)
}

@Test func whatIsCopiedThereWhileAwayLeavesThisClipboardAlone() async throws {
  let pair = Pair()
  pair.here.copy("mine")
  pair.on { $0.sync.setActive(true) }
  try await eventually(3) { pair.there.text == "mine" }
  pair.on { $0.sync.setActive(false) }
  try await settle()
  pair.there.copy("while away")
  try await settle()
  #expect(pair.here.text == "mine")
}

@Test func somethingCopiedHereAfterLeavingWinsOverALateArrival() async throws {
  let pair = Pair()
  pair.on { $0.sync.setActive(true) }
  try await settle()
  pair.on { $0.sync.setActive(false) }
  pair.here.copy("copied after leaving")
  // Copied there just before leaving, arriving only now.
  pair.on { $0.sync.receive(.init(bytes: Data("late".utf8), mime: .text), visit: 1) }
  #expect(pair.here.text == "copied after leaving")
}

@Test func aLateArrivalStillLandsWhenNothingWasCopiedHere() async throws {
  let pair = Pair()
  pair.on { $0.sync.setActive(true) }
  try await settle()
  pair.on { $0.sync.setActive(false) }
  pair.on { $0.sync.receive(.init(bytes: Data("late".utf8), mime: .text), visit: 1) }
  #expect(pair.here.text == "late")
}

@Test func contentsOfAnEarlierVisitAreIgnoredOnceNewerWasCopiedHere() async throws {
  let pair = Pair()
  pair.on { $0.sync.setActive(true) }
  try await settle()
  pair.on { $0.sync.setActive(false) }
  pair.here.copy("copied while away")
  pair.on { $0.sync.setActive(true) } // visit 2 starts with what was copied here
  try await eventually(3) { pair.there.text == "copied while away" }
  pair.on { $0.sync.receive(.init(bytes: Data("from visit 1".utf8), mime: .text), visit: 1) }
  #expect(pair.here.text == "copied while away")
}

@Test func theClipboardThereIsTouchedOnlyWhileItsDesktopIsShown() async throws {
  let pair = Pair()
  pair.desktopShown = false
  pair.here.copy("secret")
  pair.on { $0.sync.setActive(true) }
  try await settle()
  #expect(pair.there.text == nil)
  #expect(pair.failures.contains(.failed))
}

@Test func neverReadsAClipboardMacOSWouldAskAbout() async throws {
  let pair = Pair()
  pair.here.silent = false
  pair.here.copy("ask first")
  pair.on { $0.sync.setActive(true) }
  try await settle()
  #expect(pair.there.text == nil)
  #expect(pair.failures == [.failed])
}

@Test func pasteHoldsCommandVUntilTheClipboardIsThereAndKeepsOrder() async throws {
  let pair = Pair()
  let sent = NSLock()
  var inputs: [String] = []
  var hold: PasteHold!
  pair.on { pair in
    hold = PasteHold(queue: pair.queue, delivery: { pair.sync.delivery }, preparePaste: { pair.sync.preparePaste() }) { input in
      // The clipboard must already be there when ⌘V reaches the streamed Mac.
      if case let .key(key) = input { sent.withLock { inputs.append("\(key.code):\(key.phase.rawValue):\(pair.there.text ?? "-")") } }
    }
    pair.sync.setActive(true)
  }
  try await settle()
  pair.here.copy("dictated") // copied while already in the stream: only ⌘V delivers it
  pair.on { _ in
    hold.push(.key(.init(code: "MetaLeft", phase: .down)))
    hold.push(.key(.init(code: "KeyV", phase: .down)))
    hold.push(.key(.init(code: "KeyV", phase: .up)))
    hold.push(.key(.init(code: "MetaLeft", phase: .up)))
  }
  try await eventually(3) { sent.withLock { inputs.count } == 4 }
  #expect(sent.withLock { inputs } == ["MetaLeft:down:-", "KeyV:down:dictated", "KeyV:up:dictated", "MetaLeft:up:dictated"])
}

@Test func aPcPasteIsHeldThoughItArrivesAsControlV() async throws {
  // Towards a PC the viewer sends ⌘ as Ctrl, so the paste to hold is Ctrl+V; towards a Mac it is not one.
  let queue = DispatchQueue(label: "test.hold.pc")
  final class Box: @unchecked Sendable { var out: [String] = [] }
  let box = Box(), mac = Box()
  let never = Delivery()
  let pc = PasteHold(queue: queue, delivery: { never }) { input in if case let .key(key) = input { box.out.append(key.code) } }
  let toMac = PasteHold(queue: queue, delivery: { never }) { input in if case let .key(key) = input { mac.out.append(key.code) } }
  let keys: [InputMessage] = [.key(.init(code: "ControlRight", phase: .down)), .key(.init(code: "KeyV", phase: .down))]
  queue.sync {
    pc.setRemotePlatform("win32")
    toMac.setRemotePlatform(nil)
    keys.forEach { pc.push($0); toMac.push($0) }
  }
  #expect(queue.sync { box.out } == ["ControlRight"])
  #expect(queue.sync { mac.out } == ["ControlRight", "KeyV"])
}

@Test func typingAndClicksPassStraightThrough() async throws {
  let queue = DispatchQueue(label: "test.hold")
  var out: [InputMessage] = []
  let hold = PasteHold(queue: queue, delivery: { nil }) { out.append($0) }
  queue.sync {
    hold.push(.key(.init(code: "KeyA", phase: .down)))
    hold.push(.mouse(.init(button: .left, phase: .down, x: 0.5, y: 0.5)))
    hold.push(.key(.init(code: "MetaLeft", phase: .down)))
    hold.push(.key(.init(code: "KeyC", phase: .down)))
  }
  #expect(queue.sync { out.count } == 4)
}

@Test func aPasteThatNeverArrivesIsCancelledAfterThreeSeconds() async throws {
  let queue = DispatchQueue(label: "test.hold.timeout")
  final class Box: @unchecked Sendable { var out: [String] = []; var timedOut = false }
  let box = Box()
  let never = Delivery()
  let hold = PasteHold(queue: queue, delivery: { never }) { input in if case let .key(key) = input { box.out.append(key.code) } }
  hold.onPasteTimeout = { box.timedOut = true }
  queue.sync {
    hold.push(.key(.init(code: "MetaLeft", phase: .down)))
    hold.push(.key(.init(code: "KeyV", phase: .down)))
    hold.push(.key(.init(code: "MetaLeft", phase: .up)))
    hold.push(.key(.init(code: "KeyA", phase: .down)))
  }
  try await Task.sleep(for: .milliseconds(3300))
  #expect(queue.sync { box.timedOut })
  // The paste is dropped rather than pasting the old clipboard; what followed still goes, in order.
  #expect(queue.sync { box.out } == ["MetaLeft", "MetaLeft", "KeyA"])
}

private func eventually(_ seconds: Double, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(20))
  }
}
