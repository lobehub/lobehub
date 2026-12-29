import CoreGraphics
import Testing
@testable import StreamViewerApp

private let screen = CGRect(x: 0, y: 0, width: 1512, height: 944)

@Test func thePictureIsShownAtItsOwnSizeWhenItFits() {
  // A 1280×800-pixel source from a Retina Mac, on a Retina screen: 640×400 points of picture,
  // plus the 38-point title bar, kept where it was centred.
  let frame = ViewerWindowFit.fit(source: CGSize(width: 1280, height: 800), scale: 2, titleBar: 38,
                                  current: CGRect(x: 100, y: 100, width: 800, height: 538), screen: screen)
  #expect(frame.size == CGSize(width: 640, height: 438))
  #expect(frame.midX == 500 && frame.midY == 369)
}

@Test func aLargePictureIsFittedToTheScreenAtItsShape() {
  // A 2880×1800 source on the same screen: at most 95% of it, the shape kept, no black bars.
  let frame = ViewerWindowFit.fit(source: CGSize(width: 2880, height: 1800), scale: 1, titleBar: 38,
                                  current: CGRect(x: 0, y: 0, width: 800, height: 538), screen: screen)
  #expect(frame.height <= 944 * 0.95 + 0.5)
  let picture = CGSize(width: frame.width, height: frame.height - 38)
  #expect(abs(picture.width / picture.height - 1.6) < 0.01)
  // Inside the screen.
  #expect(screen.contains(frame))
}
