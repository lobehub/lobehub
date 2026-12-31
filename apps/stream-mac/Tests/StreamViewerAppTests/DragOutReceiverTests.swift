import Foundation
import StreamProtocol
import Testing
@testable import StreamViewerApp

struct DragOutReceiverTests {
  @Test func writesTheFilesUnderTheDragsFolderAndAcknowledgesThem() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("pull-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    var sent: [DragOutMessage] = []
    var items: [DragOutMessage.Item] = []
    var done: (Bool, String?)?
    let receiver = DragOutReceiver { sent.append(DragOutMessage.parse($0)!) }
    receiver.onItems = { _, got in items = got }
    receiver.onDone = { _, copied, error in done = (copied, error) }
    receiver.start(id: 4, into: root)
    #expect(sent == [.pull(id: 4)])

    let feed = { (message: DragOutMessage) in #expect(receiver.onMessage(message.json, binary: false)) }
    feed(.pulled(id: 4, items: [.init(name: "Photos", size: 5, folder: true)]))
    #expect(items.map(\.name) == ["Photos"])
    feed(.file(id: 4, path: "Photos", size: 0, folder: true))
    feed(.file(id: 4, path: "Photos/a.txt", size: 5, folder: false))
    #expect(receiver.onMessage(Data("hel".utf8), binary: true))
    #expect(receiver.onMessage(Data("lo".utf8), binary: true))
    feed(.done(id: 4, copied: true, error: nil))
    #expect(try String(contentsOf: root.appendingPathComponent("Photos/a.txt"), encoding: .utf8) == "hello")
    #expect(sent.last == .ack(id: 4, received: 5))
    #expect(done?.0 == true)
    // Not this exchange: left to the files channel's own handling.
    #expect(!receiver.onMessage(Data(#"{"t":"accept","id":1}"#.utf8), binary: false))
  }

  @Test func stopsWhenMoreBytesComeThanTheFileHas() {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("pull-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    var sent: [DragOutMessage] = []
    var done: (Bool, String?)?
    let receiver = DragOutReceiver { sent.append(DragOutMessage.parse($0)!) }
    receiver.onDone = { _, copied, error in done = (copied, error) }
    receiver.start(id: 1, into: root)
    _ = receiver.onMessage(DragOutMessage.file(id: 1, path: "a", size: 1, folder: false).json, binary: false)
    _ = receiver.onMessage(Data("too long".utf8), binary: true)
    #expect(done?.0 == false)
    #expect(sent.last == .cancel(id: 1))
  }
}
