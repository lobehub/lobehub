import Foundation
import StreamProtocol
import Testing

// The helper decodes the app's hello (to add a kept credential) and encodes it again: a field the
// struct does not know would be lost on the way to the PC.
@Test func aHelloKeepsSayingItTakesRdpUdpThroughTheHelper() throws {
  let json = #"{"type":"hello","protocol":1,"viewerName":"Mac","decoders":{"h264":true,"hevc":true},"rdpUdp":true}"#
  let message = try #require(StreamProtocol.parseControl(Data(json.utf8)))
  let encoded = try JSONSerialization.jsonObject(with: StreamProtocol.encode(message)) as? [String: Any]
  #expect(encoded?["rdpUdp"] as? Bool == true)
  let plain = #"{"type":"hello","protocol":1,"viewerName":"Mac","decoders":{"h264":true,"hevc":true}}"#
  let again = try JSONSerialization.jsonObject(with: StreamProtocol.encode(try #require(StreamProtocol.parseControl(Data(plain.utf8))))) as? [String: Any]
  #expect(again?["rdpUdp"] == nil, "an older viewer's hello says nothing about it")
}
