import Foundation
import StreamProtocol

/// Drops sent to Windows over Remote Desktop (rdp-drop) and not answered yet, by id.
struct RdpDrops {
  struct Pending: Equatable {
    let names: [String]
    /// The name Windows shows this Mac's drive by, for saying where the copies are.
    let computer: String
    let sent: Date
  }

  /// Pointer input stays off Windows this long at most while a drop is under way: Windows' own drag
  /// moves its pointer, and a move from here would pull the files somewhere else.
  static let pointerHold: TimeInterval = 3
  /// An older PC never answers; after this the viewer says where the copies are. The PC gives its
  /// drop 10 s.
  static let answerWait: TimeInterval = 12

  private var next = 0
  private var pending: [Int: Pending] = [:]

  mutating func start(_ names: [String], computer: String, at now: Date) -> Int {
    next += 1
    pending[next] = .init(names: names, computer: computer, sent: now)
    return next
  }

  /// The drop answered or given up on; nil when it is not waited for any more.
  mutating func finish(_ id: Int) -> Pending? { pending.removeValue(forKey: id) }

  func holdsPointer(at now: Date) -> Bool {
    pending.values.contains { now.timeIntervalSince($0.sent) < Self.pointerHold }
  }
}

extension InputMessage {
  /// Moves Windows' pointer or presses where it is.
  var movesPointer: Bool {
    switch self {
    case .mouse, .mouseMove, .wheel: true
    default: false
    }
  }
}

/// What the viewer says once a drop over Remote Desktop is done.
enum RdpDropNotice {
  struct Text: Equatable {
    let key: String
    let values: [String: String]
  }

  /// Where the files went, or else where their copies are on Windows.
  static func text(names: [String], dropped: Bool, pc: String, computer: String) -> Text {
    let one = names.count == 1
    let what = one ? ["name": names[0]] : ["count": "\(names.count)"]
    if dropped { return .init(key: one ? "streaming.rdp.dropped" : "streaming.rdp.droppedMany", values: what.merging(["pc": pc]) { a, _ in a }) }
    return .init(key: one ? "streaming.rdp.copied" : "streaming.rdp.copiedMany", values: what.merging(["computer": computer]) { a, _ in a })
  }
}
