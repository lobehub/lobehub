import CoreGraphics

/// Where the outline mode puts things (design "整屏模式和弹出"). The windows come front first, as the
/// other Mac stacks them; a window lower down is drawn weaker, and its name and Pop Out go on the
/// first strip along its top that the windows above it leave free.
enum OutlineLayout {
  /// 1 for the frontmost window, less for each one below, never under 0.3.
  static func weight(depth: Int) -> CGFloat { max(0.3, 1 - CGFloat(depth) * 0.2) }

  /// The strip, `height` tall and at least `minWidth` wide, nearest the top of `rect` (view points,
  /// y up) that none of `above` covers; nil when the window is covered all the way down.
  static func header(in rect: CGRect, above: [CGRect], height: CGFloat, minWidth: CGFloat, step: CGFloat = 4) -> CGRect? {
    guard rect.width >= minWidth, rect.height >= height else { return nil }
    var offset: CGFloat = 0
    while offset + height <= rect.height {
      let strip = CGRect(x: rect.minX, y: rect.maxY - offset - height, width: rect.width, height: height)
      var free = [(strip.minX, strip.maxX)]
      for cover in above where cover.minY < strip.maxY && cover.maxY > strip.minY {
        free = free.flatMap { start, end -> [(CGFloat, CGFloat)] in
          guard cover.minX < end, cover.maxX > start else { return [(start, end)] }
          return [(start, min(end, cover.minX)), (max(start, cover.maxX), end)].filter { $0.1 > $0.0 }
        }
      }
      if let widest = free.max(by: { ($0.1 - $0.0) < ($1.1 - $1.0) }), widest.1 - widest.0 >= minWidth {
        return CGRect(x: widest.0, y: strip.minY, width: widest.1 - widest.0, height: height)
      }
      offset += step
    }
    return nil
  }

  /// The frontmost of `rects` (front first) that holds `point`.
  static func hit(_ point: CGPoint, in rects: [CGRect]) -> Int? { rects.firstIndex { $0.contains(point) } }
}
