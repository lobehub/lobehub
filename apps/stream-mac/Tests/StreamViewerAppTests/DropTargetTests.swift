import CoreGraphics
import Foundation
import StreamProtocol
import Testing
@testable import StreamViewerApp

struct DropTargetTests {
  private let start = Date(timeIntervalSince1970: 1_000)

  private func waits(_ step: DropHoverGate.Step, _ seconds: TimeInterval) -> Bool {
    guard case let .wait(delay) = step else { return false }
    return abs(delay - seconds) < 1e-6
  }

  @Test func asksAtOnceThenAtMostEveryIntervalWithTheLatestPoint() {
    var gate = DropHoverGate()
    let r1 = gate.move(to: CGPoint(x: 0.1, y: 0.1), now: start)
    #expect(r1 == .send(CGPoint(x: 0.1, y: 0.1)))
    // Moved again too soon: asked once the interval is over, with wherever the files are by then.
    let r2 = gate.move(to: CGPoint(x: 0.2, y: 0.2), now: start + 0.03)
    #expect(waits(r2, DropHoverGate.interval - 0.03))
    let r3 = gate.move(to: CGPoint(x: 0.3, y: 0.3), now: start + 0.06)
    #expect(r3 == .none)
    let r4 = gate.waited(generation: gate.generation, now: start + 0.1)
    #expect(r4 == CGPoint(x: 0.3, y: 0.3))
    // Long enough after the last ask: at once again.
    let r5 = gate.move(to: CGPoint(x: 0.4, y: 0.4), now: start + 0.25)
    #expect(r5 == .send(CGPoint(x: 0.4, y: 0.4)))
  }

  @Test func asksNothingWhileTheFilesStayPut() {
    var gate = DropHoverGate()
    _ = gate.move(to: CGPoint(x: 0.5, y: 0.5), now: start)
    // AppKit's periodic updates over a still pointer.
    let r6 = gate.move(to: CGPoint(x: 0.5, y: 0.5), now: start + 0.5)
    #expect(r6 == .none)
    // Away, back and away again before the wait is over: nothing new to ask.
    let r7 = gate.move(to: CGPoint(x: 0.6, y: 0.5), now: start + 0.55)
    #expect(r7 == .send(CGPoint(x: 0.6, y: 0.5)))
    let r8 = gate.move(to: CGPoint(x: 0.5, y: 0.5), now: start + 0.58)
    #expect(waits(r8, DropHoverGate.interval - 0.03))
    let r9 = gate.move(to: CGPoint(x: 0.6, y: 0.5), now: start + 0.6)
    #expect(r9 == DropHoverGate.Step.none)
    let r10 = gate.waited(generation: gate.generation, now: start + 0.65)
    #expect(r10 == nil)
  }

  @Test func showsAnswersOnlyWhileTheFilesAreOverThePicture() {
    var gate = DropHoverGate()
    let window = ControlMessage.DropTarget(app: "Notepad", droppable: true, rect: PictureRect(height: 0.25, width: 0.5, x: 0.25, y: 0.5))
    // Before any ask: about nothing shown.
    let r10 = gate.answer(window)
    #expect(!r10)
    _ = gate.move(to: CGPoint(x: 0.5, y: 0.6), now: start)
    let r11 = gate.answer(window)
    #expect(r11)
    #expect(gate.target == window)
    let generation = gate.generation
    _ = gate.move(to: CGPoint(x: 0.7, y: 0.6), now: start + 0.01)
    gate.end()
    #expect(gate.target == nil)
    // A late answer, and the wait of the drag that ended, are about nothing shown now.
    let r12 = gate.answer(window)
    #expect(!r12)
    let r13 = gate.waited(generation: generation, now: start + 0.2)
    #expect(r13 == nil)
    // The next drag asks again at once, even at the same point.
    let r14 = gate.move(to: CGPoint(x: 0.5, y: 0.6), now: start + 0.21)
    #expect(r14 == .send(CGPoint(x: 0.5, y: 0.6)))
  }

  @Test func placesTheWindowOnALetterboxedPicture() {
    // 16:9 in a 1000×800 view: bars above and below.
    let picture = InputMapper(picture: CGSize(width: 3200, height: 1800), view: CGSize(width: 1000, height: 800)).pictureRect
    let box = DropTargetLayout.box(PictureRect(height: 0.25, width: 0.5, x: 0.25, y: 0.5), picture: picture)
    #expect(box == CGRect(x: 250, y: 118.75 + 562.5 * 0.25, width: 500, height: 562.5 * 0.25))
    // Its top left is where the pointer's own mapping puts that point of the picture.
    let corner = InputMapper(picture: CGSize(width: 3200, height: 1800), view: CGSize(width: 1000, height: 800))
      .normalized(CGPoint(x: box.minX, y: box.maxY))
    #expect(abs(corner!.x - 0.25) < 1e-9 && abs(corner!.y - 0.5) < 1e-9)
  }

  @Test func placesTheWindowOnAPillarboxedPicture() {
    // A tall picture in a wide view: bars left and right, in points whatever the screen's density.
    let picture = InputMapper(picture: CGSize(width: 1080, height: 1920), view: CGSize(width: 1200, height: 800)).pictureRect
    #expect(picture == CGRect(x: 375, y: 0, width: 450, height: 800))
    let whole = DropTargetLayout.box(PictureRect(height: 1, width: 1, x: 0, y: 0), picture: picture)
    #expect(whole == picture)
    let top = DropTargetLayout.box(PictureRect(height: 0.1, width: 1, x: 0, y: 0), picture: picture)
    #expect(top == CGRect(x: 375, y: 720, width: 450, height: 80))
  }

  @Test func putsTheTagBesideThePointerClearOfTheDraggedFilesAndAwayFromTheEdges() {
    let bounds = CGRect(x: 0, y: 0, width: 1000, height: 800)
    let size = CGSize(width: 140, height: 26)
    // Below and to the right of the pointer, past the picture of the files being dragged.
    #expect(DropTargetLayout.tag(size: size, pointer: CGPoint(x: 200, y: 400), bounds: bounds) == CGPoint(x: 240, y: 334))
    // Right half: to its left; near the bottom: above it.
    #expect(DropTargetLayout.tag(size: size, pointer: CGPoint(x: 900, y: 20), bounds: bounds) == CGPoint(x: 720, y: 60))
    // Never off the view.
    #expect(DropTargetLayout.tag(size: size, pointer: CGPoint(x: 990, y: 795), bounds: bounds) == CGPoint(x: 810, y: 729))
    #expect(DropTargetLayout.tag(size: size, pointer: nil, bounds: bounds) == nil)
  }
}
