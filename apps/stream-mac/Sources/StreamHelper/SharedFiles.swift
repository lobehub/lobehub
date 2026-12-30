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
  private var waiting: [Waiting] = []

  /// A frame from a link: what goes to the publisher now.
  mutating func fromLink(_ link: Link, _ frame: Frame) -> [Out] {
    let object = frame.binary ? nil : Self.object(frame.data)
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
    guard !frame.binary, var object = Self.object(frame.data) else { return [] }
    let t = object["t"] as? String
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
