import CoreGraphics
import Foundation
import StreamProtocol

/// Files dragged over the picture: the publisher is asked what is under them (drop-hover) at once,
/// then at most every `interval` and only when they moved, always with the latest point, as the
/// Electron viewer's ViewerClient.hoverDrop. Its answers (drop-target) show only while the files are
/// still over the picture; once they left or were let go, a late answer is about nothing shown.
struct DropHoverGate {
  enum Step: Equatable {
    case send(CGPoint)
    /// Ask again after this many seconds (`waited`), with wherever the files are by then.
    case wait(TimeInterval)
    case none
  }

  static let interval: TimeInterval = 0.1

  /// Bumped by every drag that ends, so a wait of an earlier one does nothing.
  private(set) var generation = 0
  private(set) var hovering = false
  /// What the publisher last said is under the files.
  private(set) var target: ControlMessage.DropTarget?
  private var latest: CGPoint?
  private var sent: CGPoint?
  private var sentAt: Date?
  private var waiting = false

  /// The files are at `point` (0..1 of the picture from its top left).
  mutating func move(to point: CGPoint, now: Date) -> Step {
    hovering = true
    latest = point
    if waiting || point == sent { return .none }
    if let sentAt, now.timeIntervalSince(sentAt) < Self.interval {
      waiting = true
      return .wait(Self.interval - now.timeIntervalSince(sentAt))
    }
    sent = point
    sentAt = now
    return .send(point)
  }

  /// The wait `move` asked for is over: the point to ask about, when the files moved meanwhile.
  mutating func waited(generation: Int, now: Date) -> CGPoint? {
    guard generation == self.generation, waiting else { return nil }
    waiting = false
    guard hovering, let latest, latest != sent else { return nil }
    sent = latest
    sentAt = now
    return latest
  }

  /// False for an answer about nothing shown any more.
  mutating func answer(_ target: ControlMessage.DropTarget) -> Bool {
    guard hovering else { return false }
    self.target = target
    return true
  }

  /// The files left the picture, were let go, or what it shows changed.
  mutating func end() {
    self = DropHoverGate(generation: generation + 1)
  }

  init() {}
  private init(generation: Int) { self.generation = generation }
}

/// Where the drop highlight goes over the picture (view points, y up, as AppKit's).
enum DropTargetLayout {
  /// How far the tag sits from the pointer, clear of the picture of the files being dragged.
  static let pointerGap: CGFloat = 40

  /// `rect` (0..1 of the picture from its top left) on the picture drawn in `picture`: letterboxed,
  /// in a device's body or past the view's edges, as the pointer's own mapping (InputMapper) has it.
  static func box(_ rect: PictureRect, picture: CGRect) -> CGRect {
    CGRect(x: picture.minX + rect.x * picture.width, y: picture.maxY - (rect.y + rect.height) * picture.height,
           width: rect.width * picture.width, height: rect.height * picture.height)
  }

  /// Where a tag of `size` goes (its origin): below and right of the pointer, over a window and over
  /// the desktop alike. On the right half it goes to the pointer's left, near the bottom above it, so
  /// it never runs off the picture.
  static func tag(size: CGSize, pointer: CGPoint?, bounds: CGRect) -> CGPoint? {
    guard let pointer else { return nil }
    let x = pointer.x > bounds.midX ? pointer.x - pointerGap - size.width : pointer.x + pointerGap
    let below = pointer.y - bounds.minY >= pointerGap + size.height
    var origin = CGPoint(x: x, y: below ? pointer.y - pointerGap - size.height : pointer.y + pointerGap)
    origin.x = min(max(origin.x, bounds.minX), bounds.maxX - size.width)
    origin.y = min(max(origin.y, bounds.minY), bounds.maxY - size.height)
    return origin
  }
}
