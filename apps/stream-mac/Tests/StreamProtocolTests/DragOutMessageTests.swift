import Foundation
import StreamProtocol
import Testing

struct DragOutMessageTests {
  @Test func readsBackEveryMessageItWrites() {
    let messages: [DragOutMessage] = [
      .pull(id: 1), .ack(id: 1, received: 65536), .cancel(id: 1),
      .pulled(id: 1, items: [.init(name: "a.jpg", size: 12, folder: false), .init(name: "Photos", size: 30, folder: true)]),
      .file(id: 1, path: "Photos/2026/b.png", size: 30, folder: false), .file(id: 1, path: "Photos", size: 0, folder: true),
      .done(id: 1, copied: true, error: nil), .done(id: 1, copied: false, error: "Could not read a.jpg."),
    ]
    for message in messages {
      #expect(DragOutMessage.isDragOut(message.json))
      #expect(DragOutMessage.parse(message.json) == message)
    }
    // The files channel's own messages are not this exchange.
    #expect(!DragOutMessage.isDragOut(Data(#"{"t":"offer","id":1,"name":"a","size":1}"#.utf8)))
  }

  @Test func takesNoPathThatLeavesItsFolder() {
    for path in ["", "/etc/passwd", "a/../../b", "..", "a//b", "a/", "a:b", "a/\u{1}"] {
      #expect(!DragOutMessage.isPath(path), "\(path)")
      #expect(DragOutMessage.parse(DragOutMessage.file(id: 1, path: path, size: 1, folder: false).json) == nil, "\(path)")
    }
    #expect(DragOutMessage.isPath("Photos/2026/b.png"))
    #expect(DragOutMessage.parse(Data(#"{"t":"pull-ack","id":1,"received":-1}"#.utf8)) == nil)
    #expect(DragOutMessage.parse(Data(#"{"t":"pulled","id":1,"items":[{"name":"..","size":1,"folder":false}]}"#.utf8)) == nil)
  }
}
