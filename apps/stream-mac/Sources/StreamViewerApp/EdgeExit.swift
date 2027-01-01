import CoreGraphics

/// Where a pointer that left the view crossed its edge.
enum EdgeExit {
  /// nil when `to` is still inside: something over the view took the pointer, no edge was crossed.
  static func crossing(from: CGPoint, to: CGPoint, bounds: CGRect) -> CGPoint? {
    guard !bounds.isEmpty, !bounds.insetBy(dx: 1, dy: 1).contains(to) else { return nil }
    let start = CGPoint(x: min(max(from.x, bounds.minX), bounds.maxX), y: min(max(from.y, bounds.minY), bounds.maxY))
    let dx = to.x - start.x, dy = to.y - start.y
    // How much of the way there is inside. The point where it ends, not `to` brought back into the
    // view, which would be a corner (and its hot corner) for any move past two sides.
    var part: CGFloat = 1
    if to.x < bounds.minX { part = min(part, (bounds.minX - start.x) / dx) }
    if to.x > bounds.maxX { part = min(part, (bounds.maxX - start.x) / dx) }
    if to.y < bounds.minY { part = min(part, (bounds.minY - start.y) / dy) }
    if to.y > bounds.maxY { part = min(part, (bounds.maxY - start.y) / dy) }
    return CGPoint(x: start.x + dx * part, y: start.y + dy * part)
  }
}
