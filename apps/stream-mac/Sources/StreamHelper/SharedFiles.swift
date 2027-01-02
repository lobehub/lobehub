import Foundation

/// One remote Mac's files channel, shared by every link of its session: the desktop viewer and each
/// remote app's proxy. Each link numbers its files and batches from 1, and a file's chunks carry no
/// id. So the publisher sees numbers of the session's own, its replies go back to the link a number
/// belongs to under that link's own number, and one file goes whole before another link's begins
/// (the others' messages wait, in order). Placing and revealing need no turn.
struct SharedFiles<Link: Hashable> {
  enum Out: Equatable {
    case toPublisher(binary: Bool, data: Data)
    case toLink(Link, binary: Bool, data: Data)
  }

  typealias Frame = (binary: Bool, data: Data)
  private struct Local: Hashable { let link: Link; let number: Int }
  private struct Waiting { let link: Link; let frame: Frame }

  private var nextFile = 1, nextBatch = 1
  private var files: [Local: Int] = [:], fileOwners: [Int: Local] = [:]
  private var batches: [Local: Int] = [:], batchOwners: [Int: Local] = [:]
  /// The file whose chunks the channel carries now.
  private var current: (link: Link, id: Int)?
  /// Files dragged out of the picture (DragOut.swift): the publisher sends one pull at a time, so its
  /// binary frames go to the link whose pull is under way.
  private var nextPull = 1
  private var pulls: [Local: Int] = [:], pullOwners: [Int: Local] = [:]
  private var pulling: Int?
  private var waiting: [Waiting] = []

  /// A frame from a link: what goes to the publisher now.
  mutating func fromLink(_ link: Link, _ frame: Frame) -> [Out] {
    let object = frame.binary ? nil : Self.object(frame.data)
    // Drags out wait for no file's turn: they carry no bytes this way.
    if var object, let t = object["t"] as? String, t.hasPrefix("pull") {
      guard let number = Self.number(object["id"]) else { return [] }
      let local = Local(link: link, number: number)
      if t == "pull" {
        let id = nextPull
        nextPull += 1
        pulls[local] = id
        pullOwners[id] = local
        pulling = id
        object["id"] = id
      } else {
        guard let id = pulls[local] else { return [] }
        object["id"] = id
      }
      return [.toPublisher(binary: false, data: Self.data(object))]
    }
    let takesTurn = frame.binary || object?["t"] as? String == "offer"
    let othersTurn = current.map { $0.link != link } ?? false
    if waiting.contains(where: { $0.link == link }) || (takesTurn && othersTurn) {
      waiting.append(Waiting(link: link, frame: frame))
      return []
    }
    guard var object else { return [.toPublisher(binary: true, data: frame.data)] }
    var out: [Out] = []
    switch object["t"] as? String {
    case "offer":
      guard let number = Self.number(object["id"]) else { return [] }
      let id = nextFile
      nextFile += 1
      files[Local(link: link, number: number)] = id
      fileOwners[id] = Local(link: link, number: number)
      object["id"] = id
      if let batch = Self.number(object["batch"]) { object["batch"] = batchNumber(link, batch) }
      current = (link, id)
      out.append(.toPublisher(binary: false, data: Self.data(object)))
    case "cancel":
      guard let id = Self.number(object["id"]).flatMap({ files[Local(link: link, number: $0)] }) else { return [] }
      object["id"] = id
      out.append(.toPublisher(binary: false, data: Self.data(object)))
      // The publisher says nothing back to a cancel.
      if current?.id == id { out += release() }
    case "reveal":
      guard let id = Self.number(object["id"]).flatMap({ files[Local(link: link, number: $0)] }) else { return [] }
      object["id"] = id
      out.append(.toPublisher(binary: false, data: Self.data(object)))
    case "place":
      guard let batch = Self.number(object["batch"]) else { return [] }
      object["batch"] = batchNumber(link, batch)
      out.append(.toPublisher(binary: false, data: Self.data(object)))
    default:
      out.append(.toPublisher(binary: false, data: frame.data))
    }
    return out
  }

  /// A reply from the publisher: to the link its number belongs to, and what waited for its turn.
  mutating func fromPublisher(_ frame: Frame) -> [Out] {
    if frame.binary {
      guard let pulling, let owner = pullOwners[pulling] else { return [] }
      return [.toLink(owner.link, binary: true, data: frame.data)]
    }
    guard var object = Self.object(frame.data) else { return [] }
    let t = object["t"] as? String
    if let t, t.hasPrefix("pull") {
      guard let id = Self.number(object["id"]), let owner = pullOwners[id] else { return [] }
      object["id"] = owner.number
      if t == "pull-done" || (t == "pulled" && (object["items"] as? [Any])?.isEmpty != false) {
        if pulling == id { pulling = nil }
      }
      return [.toLink(owner.link, binary: false, data: Self.data(object))]
    }
    let local: Local
    var finished: Int?
    if t == "placed" {
      guard let batch = Self.number(object["batch"]), let owner = batchOwners[batch] else { return [] }
      local = owner
      object["batch"] = owner.number
    } else {
      guard let id = Self.number(object["id"]), let owner = fileOwners[id] else { return [] }
      local = owner
      object["id"] = owner.number
      if t == "done" || t == "error" { finished = id }
    }
    var out: [Out] = [.toLink(local.link, binary: false, data: Self.data(object))]
    if let finished, current?.id == finished { out += release() }
    return out
  }

  /// A link went away: its file under way is dropped, and the next one's turn comes.
  mutating func linkClosed(_ link: Link) -> [Out] {
    waiting.removeAll { $0.link == link }
    var out: [Out] = []
    if let pulling, pullOwners[pulling]?.link == link {
      out.append(.toPublisher(binary: false, data: Self.data(["t": "pull-cancel", "id": pulling])))
      self.pulling = nil
    }
    for (local, id) in pulls where local.link == link { pulls[local] = nil; pullOwners[id] = nil }
    if let current, current.link == link {
      out.append(.toPublisher(binary: false, data: Self.data(["t": "cancel", "id": current.id])))
      out += release()
    }
    for (local, id) in files where local.link == link { files[local] = nil; fileOwners[id] = nil }
    for (local, batch) in batches where local.link == link { batches[local] = nil; batchOwners[batch] = nil }
    return out
  }

  private mutating func batchNumber(_ link: Link, _ number: Int) -> Int {
    let local = Local(link: link, number: number)
    if let batch = batches[local] { return batch }
    let batch = nextBatch
    nextBatch += 1
    batches[local] = batch
    batchOwners[batch] = local
    return batch
  }

  /// The file under way is over: what waited goes, in order, until another file takes the turn.
  private mutating func release() -> [Out] {
    current = nil
    var out: [Out] = []
    while current == nil, !waiting.isEmpty {
      let pending = waiting
      waiting = []
      for item in pending { out += fromLink(item.link, item.frame) }
      if waiting.count == pending.count { break }
    }
    return out
  }

  private static func object(_ data: Data) -> [String: Any]? {
    try? JSONSerialization.jsonObject(with: data) as? [String: Any]
  }

  private static func data(_ object: [String: Any]) -> Data {
    (try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys)) ?? Data()
  }

  /// A count as the wire carries it; never a JSON true or false.
  private static func number(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let int = number.intValue
    return Double(int) == number.doubleValue ? int : nil
  }
}
