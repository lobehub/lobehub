/// Orders input across the reliable channel (down/up/keys) and the unordered, no-retransmit pointer
/// channel (moves), as input/pointerOrder.ts does: a move is applied only when it is newer than
/// everything applied so far, so a late move can neither jump backwards nor land after the "up"
/// that ended its gesture.
struct PointerOrder {
  private var last = Int.min

  mutating func applied(_ sequence: Int) { last = max(last, sequence) }

  mutating func acceptMove(_ sequence: Int) -> Bool {
    guard sequence > last else { return false }
    last = sequence
    return true
  }
}
