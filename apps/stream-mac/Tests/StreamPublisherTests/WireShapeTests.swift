import Foundation
import StreamProtocol
import Testing

// What the native publisher sends must parse on the Electron viewer: the Swift encoder leaves nil
// optionals out, which zod's .optional() accepts. Checked end to end by
// desktopPublisher.integration.test.ts; this pins the shape the viewer saw there.
@Test func sourcesEncodeWithoutNullFields() throws {
  let data = StreamProtocol.encode(ControlMessage.sources(.init(display: .init(available: true), simulators: [])))
  let object = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
  #expect(Set(object.keys) == ["display", "quality", "scale", "simulators", "type"])
  #expect(StreamProtocol.parseControl(data) == .sources(.init(display: .init(available: true), simulators: [])))
}
