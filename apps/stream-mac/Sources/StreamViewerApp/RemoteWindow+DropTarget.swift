import AppKit
import StreamProtocol

/// What files dragged over the picture would land in: the window under them, or the desktop. The
/// stream's desktop answers from the Mac or PC itself; over Remote Desktop the PC answers from inside
/// that session, as the person signed in there sees it.
extension RemoteWindow {
  func wireDropTargets() {
    let overlay = dropTargets.overlay
    overlay.frame = view.bounds
    overlay.autoresizingMask = [.width, .height]
    view.addSubview(overlay)
    dropTargets.send = { [weak self] point in self?.send(["type": "drop-hover", "x": point.x, "y": point.y]) }
    view.onDropHover = { [weak self] hover in
      guard let self else { return }
      guard let hover, self.asksDropTargets else { return self.dropTargets.end() }
      self.dropTargets.hover(hover.picture, at: hover.view, picture: self.view.mapper.pictureRect)
    }
  }

  /// Only the desktop says what is under a point: the stream's (a single window or a device does
  /// not), or Remote Desktop's.
  private var asksDropTargets: Bool {
    guard state == "connected", view.acceptsFiles else { return false }
    if rdp != nil { return true }
    guard !waitingForDesktop, case .display = showing else { return false }
    return true
  }

  /// Answers about dropped files, which come while RDP is up too; false for any other control.
  func takeDropAnswer(_ message: ControlMessage) -> Bool {
    switch message {
    case let .rdpDropped(answer): rdpDropped(answer)
    case let .dropTarget(target): dropTargets.answered(target)
    default: return false
    }
    return true
  }
}
