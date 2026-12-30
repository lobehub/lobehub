import CoreGraphics

/// The viewer window's size for a source (the Electron viewer's fitViewerBounds): the picture at its
/// own pixels unless that, with the title bar, is over 95% of the screen; then as large as fits, at
/// its shape. Centred where the window was, kept on the screen.
enum ViewerWindowFit {
  static let maxScreenFraction = 0.95

  /// `source` in pixels, `scale` this screen's pixels per point; frames in points, origin bottom left.
  static func fit(source: CGSize, scale: CGFloat, titleBar: CGFloat, current: CGRect, screen: CGRect) -> CGRect {
    guard source.width > 0, source.height > 0 else { return current }
    let maxWidth = (screen.width * maxScreenFraction).rounded(.down)
    let maxPictureHeight = max(1, (screen.height * maxScreenFraction).rounded(.down) - titleBar)
    let factor = min(1 / max(scale, 1), maxWidth / source.width, maxPictureHeight / source.height)
    let width = max(1, (source.width * factor).rounded())
    let height = max(1, (source.height * factor).rounded()) + titleBar
    let x = min(max((current.midX - width / 2).rounded(), screen.minX), screen.maxX - width)
    let y = min(max((current.midY - height / 2).rounded(), screen.minY), screen.maxY - height)
    return CGRect(x: x, y: y, width: width, height: height)
  }
}
