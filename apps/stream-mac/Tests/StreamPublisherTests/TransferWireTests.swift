import Foundation
import Testing
@testable import StreamPublisher

@Test func fileNamesCannotEscapeDownloads() {
  #expect(Downloads.safeFileName("../../etc/passwd") == ".._.._etc_passwd")
  #expect(Downloads.safeFileName("a:b\\c\u{0007}d") == "a_b_c_d")
  #expect(Downloads.safeFileName("  ") == "file")
  #expect(Downloads.safeFileName("..") == "file")
  let long = String(repeating: "名", count: 200) + ".tar.gz"
  let safe = Downloads.safeFileName(long)
  #expect(safe.utf8.count <= 240)
  #expect(safe.hasSuffix(".gz"))
}

@Test func peerNumbersAreCheckedLikeZodDoes() {
  #expect(ClipboardMessage.parse(#"{"t":"get","id":3}"#) == .get(id: 3))
  #expect(ClipboardMessage.parse(#"{"t":"get","id":-1}"#) == nil)
  #expect(ClipboardMessage.parse(#"{"t":"get","id":1.5}"#) == nil)
  #expect(ClipboardMessage.parse(#"{"t":"get","id":true}"#) == nil)
  #expect(ClipboardMessage.parse(#"{"t":"data","id":1,"mime":"text/plain","size":10485761}"#) == nil)
  #expect(ClipboardMessage.parse(#"{"t":"data","id":1,"mime":"text/html","size":1}"#) == nil)
  #expect(ViewerFileMessage.parse(#"{"t":"place","batch":1,"x":1.2,"y":0}"#) == nil)
  #expect(ViewerFileMessage.parse(#"{"t":"offer","id":1,"name":"","size":1}"#) == nil)
  #expect(ViewerFileMessage.parse(#"{"t":"offer","id":1,"name":"a","size":4,"batch":2}"#) == .offer(batch: 2, id: 1, name: "a", size: 4))
}

@Test func clipboardTransfersRejectWhatWasNotAnnounced() {
  var receiver = ClipboardReceiver()
  #expect(receiver.push(Data([1]), binary: true) == .invalid("clipboard bytes without a header"))
  #expect(receiver.push(Data(#"{"t":"data","id":1,"mime":"text/plain","size":2}"#.utf8), binary: false) == nil)
  #expect(receiver.push(Data([1, 2, 3]), binary: true) == .invalid("more clipboard bytes than announced"))
  #expect(receiver.push(Data(#"{"t":"data","id":2,"mime":"text/plain","size":0}"#.utf8), binary: false)
    == .content(.init(bytes: Data(), mime: .text), id: 2, visit: nil))
}
