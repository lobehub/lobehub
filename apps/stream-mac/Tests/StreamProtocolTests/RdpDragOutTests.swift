import Foundation
import StreamProtocol
import Testing

struct RdpDragOutTests {
  @Test func readsAndWritesTheDragOutExchange() throws {
    let out = ControlMessage.rdpDragOut(.init(id: 4, x: 3839, y: 640))
    #expect(StreamProtocol.parseControl(StreamProtocol.encode(out)) == out)
    let files = try #require(StreamProtocol.parseControl(Data(#"{"type":"rdp-drag-files","id":4,"files":[{"name":"a.jpg","size":12,"folder":false},{"name":"Photos","size":0,"folder":true}]}"#.utf8)))
    #expect(files == .rdpDragFiles(.init(id: 4, files: [.init(name: "a.jpg", size: 12, folder: false), .init(name: "Photos", size: 0, folder: true)])))
    let copied = try #require(StreamProtocol.parseControl(Data(#"{"type":"rdp-drag-copied","id":4,"copied":false,"error":"disk full"}"#.utf8)))
    #expect(copied == .rdpDragCopied(.init(id: 4, copied: false, error: "disk full")))
  }

  @Test func refusesNamesThatReachOutOfTheFolder() {
    for name in ["", ".", "..", "a/b", "a\\b", "c:x", "a\u{1}"] {
      let message: [String: Any] = ["type": "rdp-drag-files", "id": 1, "files": [["name": name, "size": 1, "folder": false]]]
      let data = try! JSONSerialization.data(withJSONObject: message)
      #expect(StreamProtocol.parseControl(data) == nil, "\(name)")
    }
    #expect(StreamProtocol.parseControl(Data(#"{"type":"rdp-drag-out","id":1,"x":-1,"y":0}"#.utf8)) == nil)
  }
}
