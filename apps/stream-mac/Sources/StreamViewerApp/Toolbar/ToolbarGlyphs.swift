import AppKit

/// The viewer toolbar's own icons (design board "toolbar icons", B: duotone), drawn on a 24-pt grid
/// as on the board: a body is outlined over a faint tint of itself, lines are stroked, and a body in
/// front (the front window, the clipboard's clip) hides what it covers. Off they are template
/// images the system tints; on they take the app icon's blue-to-teal.
enum ToolbarGlyph: CaseIterable {
  case window, layers, fit, rdp, scaleSharp, scaleFast, soundOn, soundOff, clipboard, clipboardSync, keyboard, quality, qualityLimited, stats, pin
}

enum ToolbarGlyphs {
  private enum Part {
    /// Its tint replaces what was drawn under it, so a body in front hides the one behind.
    case body(String)
    case line(String)
    case dot(CGFloat, CGFloat, CGFloat)
  }

  private static func rect(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> String {
    "M\(x + r) \(y)h\(w - 2 * r)a\(r) \(r) 0 0 1 \(r) \(r)v\(h - 2 * r)a\(r) \(r) 0 0 1 -\(r) \(r)h-\(w - 2 * r)a\(r) \(r) 0 0 1 -\(r) -\(r)v-\(h - 2 * r)a\(r) \(r) 0 0 1 \(r) -\(r)z"
  }

  private static let speaker = Part.body("M3.5 9.5h3.2l4.8-4.2v13.4l-4.8-4.2H3.5z")
  private static let board = Part.body(rect(5, 4.5, 14, 16.5, 2.6))
  private static let clip = Part.body(rect(8.75, 2.75, 6.5, 3.6, 1.3))
  private static let gauge = Part.body("M3.8 16a8.2 8.2 0 0 1 16.4 0z")
  private static let screen = Part.body(rect(3, 4.2, 18, 12.6, 2.4))

  private static func parts(_ glyph: ToolbarGlyph) -> [Part] {
    switch glyph {
    case .window: [.body(rect(2.8, 4.2, 13, 10, 2.2)), .body(rect(8.2, 9.6, 13, 10, 2.2)), .dot(10.9, 12.2, 0.95)]
    case .layers: [.body(rect(2.5, 3.5, 11.5, 8.5, 2)), .body(rect(6.25, 7.75, 11.5, 8.5, 2)), .body(rect(10, 12, 11.5, 8.5, 2))]
    // A bolt: the faster picture of high-performance mode (RDP).
    case .rdp: [.body("M13.4 2.8 5.2 13.4h6.1l-1.1 7.8 8.4-10.9h-6.2z")]
    // A screen on its stand: fine pixels for Sharp, two coarse blocks for Fast.
    case .scaleSharp: [screen, .line("M12 16.8v3"), .line("M8.5 20h7")]
      + [7.6, 10.5, 13.4, 16.3].flatMap { x in [8, 10.9, 13.8].map { y in Part.dot(x, y, 0.85) } }
    case .scaleFast: [screen, .line("M12 16.8v3"), .line("M8.5 20h7"), .body(rect(6.6, 7.1, 4.6, 6.6, 1.1)), .body(rect(12.8, 7.1, 4.6, 6.6, 1.1))]
    case .fit: ["M4 9.5V6.2A2.2 2.2 0 0 1 6.2 4h3.3", "M14.5 4h3.3A2.2 2.2 0 0 1 20 6.2v3.3",
                "M20 14.5v3.3a2.2 2.2 0 0 1-2.2 2.2h-3.3", "M9.5 20H6.2A2.2 2.2 0 0 1 4 17.8v-3.3"].map { .line($0) }
    case .soundOn: [speaker, .line("M15 9.2a4 4 0 0 1 0 5.6"), .line("M17.7 6.5a7.8 7.8 0 0 1 0 11")]
    case .soundOff: [speaker, .line("M15.6 9.6l4.8 4.8"), .line("M20.4 9.6l-4.8 4.8")]
    case .clipboard: [board, clip, .line("M9 11.5h6"), .line("M9 15h4")]
    case .clipboardSync: [board, clip, .line("M8.9 14.6a3.2 3.2 0 0 1 5.5-2.6"), .line("M15.1 13.4a3.2 3.2 0 0 1-5.5 2.6"),
                          .line("M14.7 10v2.3h-2.3"), .line("M9.3 18v-2.3h2.3")]
    // Two rows of keys over a space bar.
    case .keyboard: [.body(rect(2.5, 6, 19, 12.5, 2.8))] + [7.2, 10.4, 13.6, 16.8].map { .dot($0, 9.8, 0.95) }
      + [8.8, 12, 15.2].map { .dot($0, 12.6, 0.95) } + [.line("M8.6 15.4h6.8")]
    case .quality: [gauge, .line("M12 16l3.7-4.8"), .dot(12, 16, 1.5)]
    case .qualityLimited: [gauge, .line("M12 16l-4.6-2.4"), .dot(12, 16, 1.5)]
    case .stats: [.body(rect(3.5, 4.5, 17, 15, 3.2)), .line("M7 15.2l3-3.7 3 2.5 4-5.2")]
    case .pin: [.body("M8.6 3.5h6.8l-1 1.3v4.5l3.1 3.8H6.5l3.1-3.8V4.8z"), .line("M12 13.1v7.4")]
    }
  }

  static let accent = (NSColor(srgbRed: 0.227, green: 0.553, blue: 1, alpha: 1), NSColor(srgbRed: 0.122, green: 0.71, blue: 0.769, alpha: 1))

  /// `size` points square; redrawn at whatever scale and appearance it is shown in.
  static func image(_ glyph: ToolbarGlyph, on: Bool, size: CGFloat = 18) -> NSImage {
    let parts = parts(glyph)
    let image = NSImage(size: NSSize(width: size, height: size), flipped: false) { rect in
      guard let context = NSGraphicsContext.current?.cgContext else { return false }
      let scale = max(1, context.userSpaceToDeviceSpaceTransform.a)
      guard let mask = mask(parts, pixels: Int((rect.width * scale).rounded()), tint: on ? 0.32 : 0.16) else { return false }
      context.saveGState()
      context.clip(to: rect, mask: mask)
      if on {
        let colors = [accent.0.cgColor, accent.1.cgColor] as CFArray
        if let gradient = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors, locations: [0, 1]) {
          context.drawLinearGradient(gradient, start: CGPoint(x: rect.minX, y: rect.maxY), end: CGPoint(x: rect.maxX, y: rect.minY), options: [])
        }
      } else {
        context.setFillColor(NSColor.black.cgColor)
        context.fill(rect)
      }
      context.restoreGState()
      return true
    }
    image.isTemplate = !on
    return image
  }

  /// The glyph's coverage as a grey image (white = ink), y up, `pixels` square.
  private static func mask(_ parts: [Part], pixels: Int, tint: CGFloat) -> CGImage? {
    guard pixels > 0, let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return nil }
    let s = CGFloat(pixels) / 24
    context.setFillColor(gray: 0, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: pixels, height: pixels))
    // The SVG grid is y down.
    context.translateBy(x: 0, y: CGFloat(pixels))
    context.scaleBy(x: s, y: -s)
    context.setLineCap(.round)
    context.setLineJoin(.round)
    context.setLineWidth(1.5)
    for part in parts {
      switch part {
      case let .body(d):
        let path = SVGPath.parse(d)
        context.setFillColor(gray: tint, alpha: 1)
        context.addPath(path)
        context.fillPath()
        context.setStrokeColor(gray: 1, alpha: 1)
        context.addPath(path)
        context.strokePath()
      case let .line(d):
        context.setStrokeColor(gray: 1, alpha: 1)
        context.addPath(SVGPath.parse(d))
        context.strokePath()
      case let .dot(x, y, r):
        context.setFillColor(gray: 1, alpha: 1)
        context.fillEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
      }
    }
    return context.makeImage()
  }
}

/// SVG path data (M L H V A Z, absolute and relative) as a CGPath, for the glyphs above.
enum SVGPath {
  static func parse(_ d: String) -> CGPath {
    let path = CGMutablePath()
    var tokens = tokenize(d)[...]
    var current = CGPoint.zero, start = CGPoint.zero
    var command: Character = "M"
    func number() -> CGFloat {
      guard case let .number(n)? = tokens.first else { return 0 }
      tokens.removeFirst()
      return n
    }
    func nextIsNumber() -> Bool { if case .number? = tokens.first { return true } else { return false } }
    while !tokens.isEmpty {
      if case let .command(c)? = tokens.first {
        command = c
        tokens.removeFirst()
      }
      let relative = command.isLowercase
      let base = relative ? current : .zero
      switch command.uppercased().first! {
      case "M":
        current = CGPoint(x: base.x + number(), y: base.y + number())
        start = current
        path.move(to: current)
        command = relative ? "l" : "L" // further pairs are lines
      case "L":
        current = CGPoint(x: base.x + number(), y: base.y + number())
        path.addLine(to: current)
      case "H":
        current.x = (relative ? current.x : 0) + number()
        path.addLine(to: current)
      case "V":
        current.y = (relative ? current.y : 0) + number()
        path.addLine(to: current)
      case "A":
        let rx = number(), ry = number(), rotation = number(), large = number() != 0, sweep = number() != 0
        let end = CGPoint(x: base.x + number(), y: base.y + number())
        addArc(path, from: current, to: end, rx: rx, ry: ry, rotation: rotation, large: large, sweep: sweep)
        current = end
      case "Z":
        path.closeSubpath()
        current = start
      default:
        tokens.removeFirst()
      }
      if command.uppercased() == "Z", nextIsNumber() { tokens.removeFirst() }
    }
    return path
  }

  private enum Token { case command(Character), number(CGFloat) }

  private static func tokenize(_ d: String) -> [Token] {
    var out: [Token] = []
    var digits = ""
    func flush() {
      if let n = Double(digits) { out.append(.number(CGFloat(n))) }
      digits = ""
    }
    for ch in d {
      if ch.isLetter, ch != "e" {
        flush()
        out.append(.command(ch))
      } else if ch == "-", !digits.isEmpty, digits.last != "e" {
        flush()
        digits = "-"
      } else if ch == ".", digits.contains(".") {
        flush()
        digits = "."
      } else if ch.isNumber || ch == "." || ch == "-" || ch == "e" {
        digits.append(ch)
      } else {
        flush()
      }
    }
    flush()
    return out
  }

  /// The SVG endpoint arc (F.6.5 of the spec) as cubic Béziers.
  private static func addArc(_ path: CGMutablePath, from p0: CGPoint, to p1: CGPoint, rx: CGFloat, ry: CGFloat,
                             rotation: CGFloat, large: Bool, sweep: Bool) {
    var rx = abs(rx), ry = abs(ry)
    guard rx > 0, ry > 0, p0 != p1 else { path.addLine(to: p1); return }
    let phi = rotation * .pi / 180, cosPhi = cos(phi), sinPhi = sin(phi)
    let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
    let x1 = cosPhi * dx + sinPhi * dy, y1 = -sinPhi * dx + cosPhi * dy
    let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
    if lambda > 1 { rx *= sqrt(lambda); ry *= sqrt(lambda) }
    let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
    let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
    var coef = sqrt(max(0, num / den))
    if large == sweep { coef = -coef }
    let cx1 = coef * rx * y1 / ry, cy1 = -coef * ry * x1 / rx
    let cx = cosPhi * cx1 - sinPhi * cy1 + (p0.x + p1.x) / 2
    let cy = sinPhi * cx1 + cosPhi * cy1 + (p0.y + p1.y) / 2
    func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
      let a = atan2(ux * vy - uy * vx, ux * vx + uy * vy)
      return a
    }
    let theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
    var delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
    if !sweep, delta > 0 { delta -= 2 * .pi }
    if sweep, delta < 0 { delta += 2 * .pi }
    let segments = max(1, Int(ceil(abs(delta) / (.pi / 2))))
    let step = delta / CGFloat(segments)
    let k = 4 / 3 * tan(step / 4)
    func point(_ t: CGFloat) -> CGPoint {
      CGPoint(x: cx + rx * cos(t) * cosPhi - ry * sin(t) * sinPhi, y: cy + rx * cos(t) * sinPhi + ry * sin(t) * cosPhi)
    }
    func derivative(_ t: CGFloat) -> CGPoint {
      CGPoint(x: -rx * sin(t) * cosPhi - ry * cos(t) * sinPhi, y: -rx * sin(t) * sinPhi + ry * cos(t) * cosPhi)
    }
    var t = theta1
    for _ in 0..<segments {
      let a = point(t), b = point(t + step), da = derivative(t), db = derivative(t + step)
      path.addCurve(to: b, control1: CGPoint(x: a.x + k * da.x, y: a.y + k * da.y), control2: CGPoint(x: b.x - k * db.x, y: b.y - k * db.y))
      t += step
    }
  }
}
