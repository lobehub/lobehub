import Foundation
import Testing
@testable import StreamProtocol

struct RdpFrameRateTests {
  private func control(_ json: String) -> ControlMessage? { StreamProtocol.parseControl(Data(json.utf8)) }

  @Test func asksForAFrameRateAndReadsTheAnswer() throws {
    let encoded = try JSONSerialization.jsonObject(with: StreamProtocol.encode(ControlMessage.rdpFrameRate(.init(fps: 60)))) as? NSDictionary
    #expect(encoded == ["type": "rdp-frame-rate", "fps": 60])
    #expect(control(#"{"type":"rdp-frame-rate","fps":60,"set":true}"#) == .rdpFrameRate(.init(fps: 60, set: true)))
    #expect(control(#"{"type":"rdp-frame-rate","fps":30,"set":false}"#) == .rdpFrameRate(.init(fps: 30, set: false)))
    #expect(control(#"{"type":"rdp-frame-rate","fps":45}"#) == nil)
  }

  @Test func readsWhetherThePcSetsTheFrameRate() {
    let sources = #"{"type":"sources","display":{"available":true},"simulators":[],"platform":"win32","rdpFrameRate":true}"#
    guard case let .sources(s)? = control(sources) else { Issue.record("not sources"); return }
    #expect(s.rdpFrameRate == true)
  }
}
