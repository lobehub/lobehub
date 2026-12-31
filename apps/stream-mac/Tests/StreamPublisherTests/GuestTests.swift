import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

private final class Capture: VideoSource, @unchecked Sendable {
  func requestKeyframe() {}
  func setBitrate(_ bitsPerSecond: Int) {}
  func close() {}
}

private final class Hands: PointerKeyboard, @unchecked Sendable {
  private let lock = NSLock()
  private var items: [String] = []
  var all: [String] { lock.withLock { items } }
  private func add(_ item: String) { lock.withLock { items.append(item) } }
  func move(x: Double, y: Double) { add("move") }
  func button(_ button: InputMessage.Mouse.Button, down: Bool, x: Double, y: Double) { add("button") }
  func wheel(dx: Double, dy: Double, x: Double, y: Double, phase: InputMessage.Wheel.Phase?, momentum: InputMessage.Wheel.Momentum?) { add("wheel") }
  func gesture(_ gesture: InputMessage.Gesture, x: Double, y: Double) { add("gesture") }
  func key(_ keyCode: UInt16, down: Bool) { add("key") }
  func close() {}
}

private final class Board: ClipboardBackend, @unchecked Sendable {
  var written: [ClipboardContent] = []
  func read() throws -> ClipboardContent? { ClipboardContent(bytes: Data("a password".utf8), mime: .text) }
  func write(_ content: ClipboardContent) throws { written.append(content) }
}

/// Streams the desktop with no capture behind it, and applies one press and one key.
private func inputReaching(_ guest: GuestAccess?) throws -> [String] {
  let session = try #require(PublisherSession(iceServers: [], bindAddress: "127.0.0.1"))
  var options = DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: true) }, openInput: { _ in nil })
  options.guest = guest
  let publisher = DesktopPublisher(session: session, options: options)
  defer { publisher.close(); session.close() }
  let hands = Hands()
  publisher.queue.sync { publisher.activate(.init(source: .display, capture: Capture(), input: hands, watcher: nil)) }
  session.onInput?(.mouse(.init(button: .left, phase: .down, x: 0.5, y: 0.5)))
  session.onInput?(.key(.init(code: "KeyA", phase: .down)))
  publisher.queue.sync {}
  return hands.all
}

@Test func aGuestWhoMayOnlyWatchMovesAndTypesNothing() throws {
  #expect(try inputReaching(.view) == [])
  #expect(try !inputReaching(.control).isEmpty)
  #expect(try !inputReaching(nil).isEmpty)
}

@Test func aGuestAsksForTheDesktopAndNothingBesideIt() throws {
  func message(_ json: String) throws -> ControlMessage { try #require(StreamProtocol.parseControl(Data(json.utf8)), "\(json)") }
  #expect(try GuestAccess.admits(message(#"{"type":"select","source":{"kind":"display"}}"#)))
  #expect(GuestAccess.admits(.listWindows)) // answered with none
  for message: ControlMessage in [
    .openWindow(.init(windowId: 1)), .closeWindow(.init(windowId: 1)), .focusWindow(.init(windowId: 1)),
    .quitApp(.init(bundleId: "a")), .launchApp(.init(bundleId: "a")), .appIcon(.init(bundleId: "a")), .appMenu(.init(bundleId: "a")),
    try message(#"{"type":"drop-hover","x":0,"y":0}"#),
  ] {
    #expect(!GuestAccess.admits(message), "\(message)")
  }
}

@Test func aGuestPutsTextOnTheClipboardButReadsNothingFromIt() {
  let board = Board()
  var sent: [String] = []
  let server = ClipboardServer(backend: { board }, send: { sent.append(String(decoding: $0.data, as: UTF8.self)) }, writeOnly: true, sync: nil)
  server.onMessage(Data(#"{"t":"get","id":1}"#.utf8), binary: false)
  server.onMessage(Data(#"{"t":"sync","id":2,"active":true,"visit":1}"#.utf8), binary: false)
  #expect(sent.count == 2)
  #expect(sent.allSatisfy { $0.contains(#""error""#) && !$0.contains("password") })
  encodeContent(3, ClipboardContent(bytes: Data("hi".utf8), mime: .text)).forEach { server.onMessage($0.data, binary: $0.binary) }
  #expect(board.written.map { String(decoding: $0.bytes, as: UTF8.self) } == ["hi"])
}
