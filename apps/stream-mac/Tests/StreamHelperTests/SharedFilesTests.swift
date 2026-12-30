import Foundation
import Testing
@testable import StreamHelper

// Two remote apps of one Mac (two proxy links of one session) dropping files at once: one files
// channel, chunks without ids, and each link numbering its files and batches from 1.

private func json(_ object: [String: Any]) -> Data { try! JSONSerialization.data(withJSONObject: object, options: .sortedKeys) }
private func text(_ object: [String: Any]) -> (binary: Bool, data: Data) { (false, json(object)) }
private func object(_ data: Data) -> NSDictionary { try! JSONSerialization.jsonObject(with: data) as! NSDictionary }

private func toPublisher(_ out: [SharedFiles<String>.Out]) -> [String] {
  out.compactMap {
    guard case let .toPublisher(binary, data) = $0 else { return nil }
    return binary ? "chunk \(String(decoding: data, as: UTF8.self))" : String(decoding: json(object(data) as! [String: Any]), as: UTF8.self)
  }
}

private func toLinks(_ out: [SharedFiles<String>.Out]) -> [String] {
  out.compactMap {
    guard case let .toLink(link, _, data) = $0 else { return nil }
    return "\(link) " + String(decoding: json(object(data) as! [String: Any]), as: UTF8.self)
  }
}

@Test func oneLinksFileGoesWholeBeforeTheNextLinksBegins() {
  var files = SharedFiles<String>()
  let a1 = files.fromLink("a", text(["t": "offer", "id": 1, "name": "a.txt", "size": 3]))
  let b1 = files.fromLink("b", text(["t": "offer", "id": 1, "name": "b.txt", "size": 3]))
  #expect(toPublisher(a1) == [#"{"id":1,"name":"a.txt","size":3,"t":"offer"}"#])
  #expect(b1.isEmpty) // waits: a's chunks carry no id

  #expect(toLinks(files.fromPublisher(text(["t": "accept", "id": 1]))) == [#"a {"id":1,"t":"accept"}"#])
  #expect(toPublisher(files.fromLink("a", (true, Data("aaa".utf8)))) == ["chunk aaa"])
  #expect(toLinks(files.fromPublisher(text(["t": "ack", "id": 1, "received": 3]))) == [#"a {"id":1,"received":3,"t":"ack"}"#])

  // a's file is done: b's offer goes, under an id of the session's own.
  let done = files.fromPublisher(text(["t": "done", "id": 1, "name": "a.txt"]))
  #expect(toLinks(done) == [#"a {"id":1,"name":"a.txt","t":"done"}"#])
  #expect(toPublisher(done) == [#"{"id":2,"name":"b.txt","size":3,"t":"offer"}"#])
  #expect(toLinks(files.fromPublisher(text(["t": "accept", "id": 2]))) == [#"b {"id":1,"t":"accept"}"#])
  #expect(toPublisher(files.fromLink("b", (true, Data("bbb".utf8)))) == ["chunk bbb"])
  #expect(toLinks(files.fromPublisher(text(["t": "error", "id": 2, "code": "write_failed", "message": "disk full"])))
    == [#"b {"code":"write_failed","id":1,"message":"disk full","t":"error"}"#])
}

@Test func eachLinksBatchesAndRevealsAreItsOwn() {
  var files = SharedFiles<String>()
  _ = files.fromLink("a", text(["t": "offer", "id": 1, "batch": 1, "name": "a.txt", "size": 1]))
  _ = files.fromPublisher(text(["t": "done", "id": 1, "name": "a.txt"]))
  let b = files.fromLink("b", text(["t": "offer", "id": 1, "batch": 1, "name": "b.txt", "size": 1]))
  #expect(toPublisher(b) == [#"{"batch":2,"id":2,"name":"b.txt","size":1,"t":"offer"}"#])
  _ = files.fromPublisher(text(["t": "done", "id": 2, "name": "b.txt"]))

  // Placing and revealing need no turn; each reaches the publisher under the session's numbers.
  #expect(toPublisher(files.fromLink("a", text(["t": "place", "batch": 1, "x": 0.5, "y": 0.5])))
    == [#"{"batch":1,"t":"place","x":0.5,"y":0.5}"#])
  #expect(toPublisher(files.fromLink("b", text(["t": "place", "batch": 1, "x": 0.25, "y": 0.5])))
    == [#"{"batch":2,"t":"place","x":0.25,"y":0.5}"#])
  #expect(toLinks(files.fromPublisher(text(["t": "placed", "batch": 2, "dropped": true, "app": "TextEdit"])))
    == [#"b {"app":"TextEdit","batch":1,"dropped":true,"t":"placed"}"#])
  #expect(toPublisher(files.fromLink("b", text(["t": "reveal", "id": 1]))) == [#"{"id":2,"t":"reveal"}"#])
  // Something the publisher numbered for no link goes nowhere.
  #expect(files.fromPublisher(text(["t": "done", "id": 99, "name": "x"])).isEmpty)
}

@Test func aCancelledOrClosedTransferGivesTheChannelToTheNext() {
  var files = SharedFiles<String>()
  _ = files.fromLink("a", text(["t": "offer", "id": 1, "name": "a.txt", "size": 9]))
  _ = files.fromLink("b", text(["t": "offer", "id": 1, "name": "b.txt", "size": 9]))
  _ = files.fromLink("c", text(["t": "offer", "id": 5, "name": "c.txt", "size": 9]))
  // The publisher says nothing back to a cancel.
  let cancelled = files.fromLink("a", text(["t": "cancel", "id": 1]))
  #expect(toPublisher(cancelled) == [#"{"id":1,"t":"cancel"}"#, #"{"id":2,"name":"b.txt","size":9,"t":"offer"}"#])
  // b's app quits halfway: the publisher drops b's file, and c's goes.
  let closed = files.linkClosed("b")
  #expect(toPublisher(closed) == [#"{"id":2,"t":"cancel"}"#, #"{"id":3,"name":"c.txt","size":9,"t":"offer"}"#])
  #expect(toLinks(files.fromPublisher(text(["t": "accept", "id": 3]))) == [#"c {"id":5,"t":"accept"}"#])
}
