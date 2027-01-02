import Foundation
import Testing
@testable import StreamProtocol

struct RdpDropTests {
  private func control(_ json: String) -> ControlMessage? { StreamProtocol.parseControl(Data(json.utf8)) }

  @Test func readsAndWritesADropOverRemoteDesktop() throws {
    let json = #"{"type":"rdp-drop","id":7,"x":1919,"y":0,"names":["a.jpg","Photos 2","\u62a5\u544a.pdf"]}"#
    guard case let .rdpDrop(drop)? = control(json) else { Issue.record("not rdp-drop"); return }
    #expect(drop == .init(id: 7, names: ["a.jpg", "Photos 2", "报告.pdf"], x: 1919, y: 0))
    let encoded = try JSONSerialization.jsonObject(with: StreamProtocol.encode(ControlMessage.rdpDrop(drop))) as? NSDictionary
    #expect(encoded == ["type": "rdp-drop", "id": 7, "x": 1919, "y": 0, "names": ["a.jpg", "Photos 2", "报告.pdf"]])
  }

  @Test func refusesNamesThatReachPastTheDrive() {
    for names in [#"[]"#, #"["..\\x"]"#, #"["a/b"]"#, #"[".."]"#, #"["c:x"]"#, #"["a "]"#, #"["a."]"#, #"[""]"#, #"["a\u0001"]"#, "[1]"] {
      #expect(control(#"{"type":"rdp-drop","id":1,"x":0,"y":0,"names":"# + names + "}") == nil, "\(names)")
    }
    #expect(control(#"{"type":"rdp-drop","id":1,"x":-1,"y":0,"names":["a"]}"#) == nil)
    #expect(control(#"{"type":"rdp-drop","x":0,"y":0,"names":["a"]}"#) == nil)
    let many = (0...ControlMessage.RdpDrop.maxNames).map { "\"f\($0)\"" }.joined(separator: ",")
    #expect(control(#"{"type":"rdp-drop","id":1,"x":0,"y":0,"names":["# + many + "]}") == nil)
  }

  @Test func namesWindowsCanOpenInTheDrive() {
    #expect(ControlMessage.RdpDrop.isDropName("Report 2.pdf"))
    #expect(ControlMessage.RdpDrop.isDropName(".env"))
    #expect(ControlMessage.RdpDrop.isDropName(String(repeating: "a", count: 255)))
    #expect(!ControlMessage.RdpDrop.isDropName(String(repeating: "a", count: 256)))
    // As Windows counts: two UTF-16 units each.
    #expect(ControlMessage.RdpDrop.isDropName(String(repeating: "😀", count: 127)))
    #expect(!ControlMessage.RdpDrop.isDropName(String(repeating: "😀", count: 128)))
    for bad in ["", ".", "..", "a\\b", "a/b", "a:b", "a*", "a?", "a\"b", "a<b", "a>b", "a|b", "a.", "a ", "a\u{7}"] {
      #expect(!ControlMessage.RdpDrop.isDropName(bad), "\(bad)")
    }
  }

  @Test func readsThePcsAnswer() {
    #expect(control(#"{"type":"rdp-dropped","id":7,"dropped":true}"#) == .rdpDropped(.init(dropped: true, error: nil, id: 7)))
    #expect(control(#"{"type":"rdp-dropped","id":7,"dropped":false,"error":"No Remote Desktop session to drop into."}"#)
      == .rdpDropped(.init(dropped: false, error: "No Remote Desktop session to drop into.", id: 7)))
    #expect(control(#"{"type":"rdp-dropped","id":7}"#) == nil)
  }
}
