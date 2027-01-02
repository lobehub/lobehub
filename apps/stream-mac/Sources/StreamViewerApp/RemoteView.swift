import AppKit
import CoreImage
import AVFoundation
import StreamLink
import StreamProtocol

/// The remote picture in a layer-backed view, and the local pointer and keys over it as wire input.
/// Keys go to the remote Mac, menu shortcuts included (they stay reachable with the mouse).
public final class RemoteView: NSView {
  public var onInput: ((InputMessage) -> Void)?
  /// The picture failed to decode: a keyframe starts it again.
  public var onNeedKeyframe: (() -> Void)?
  /// A pointer move before it goes to the other Mac; true keeps it on this one (full screen's toolbar).
  public var onPointerMove: ((NSEvent) -> Bool)?
  /// A shortcut this Mac keeps although the pointer is on the picture.
  public var keepsLocal: ((NSEvent) -> Bool)?
  /// Files dropped on the picture, and where (0..1 from the top left).
  public var onDropFiles: (([URL], CGPoint) -> Void)?
  /// False while the publisher takes no dropped files (a Windows PC): a drag shows it cannot drop.
  public var acceptsFiles = true
  /// Files dragged over the picture: where (0..1 from the top left) and the pointer (view points);
  /// nil once they left it or were let go (RemoteView+Drop).
  public var onDropHover: (((picture: CGPoint, view: CGPoint)?) -> Void)?

  /// Set for one streamed window (a fusion window): input carries it, the picture fills the view
  /// (the window is the picture's size), and a drag starting in the top `localDragBand` points moves
  /// this local window instead of the remote one.
  public var windowId: Int? {
    didSet { display.videoGravity = windowId == nil ? .resizeAspect : .resize }
  }
  public var localDragBand: CGFloat = 0
  /// A left press that went to the other Mac and is still held there.
  public private(set) var remoteLeftHeld = false
  private var takeOverDrag = false
  /// The local window took over a drag the other Mac had started moving its window by.
  public var onLocalDrag: (() -> Void)?

  /// The remote window moves under a press that went to it (its title bar, an app's drag area):
  /// the next drag lets go there and moves this window here instead, with no round trip per step.
  public func takeOverRemoteDrag() { if remoteLeftHeld { takeOverDrag = true } }
  /// Remote Desktop: the pointer left the picture with the left button held (a drag on Windows may be
  /// heading out), and came back. Pointer input stays off Windows while it is out.
  public var onDragOut: (() -> Void)?
  public var onDragOutBack: (() -> Void)?
  public private(set) var draggingOut = false
  /// The latest drag event while out, for starting a drag here that takes over.
  public private(set) var dragOutEvent: NSEvent?
  /// Where the pointer last was on the picture (0..1), where Windows' pointer stays while out.
  public private(set) var lastOnPicture: CGPoint?
  /// The drag that took over ended: Windows' button comes up where its pointer stayed.
  public func endDragOut() {
    guard draggingOut else { return }
    draggingOut = false
    dragOutEvent = nil
    remoteLeftHeld = false
    if let p = lastOnPicture { emit(.mouse(.init(button: .left, phase: .up, x: p.x, y: p.y))) }
  }

  /// Every keyframe as it is shown, for reading the picture (a fusion window's title bar colour).
  public var onKeyframe: ((CMSampleBuffer) -> Void)?
  /// Clicks in a fusion window's title bar are the remote window's; a drag there moves this one
  /// only through `localDragBand`.
  public override var mouseDownCanMoveWindow: Bool { false }
  private var pendingDown: NSEvent?
  /// ⌥⌘ held alone: the outline mode (whole screen) or Put Back (a fusion window).
  public var onChord: (() -> Void)?
  /// ⌥⌘ let go after `onChord` fired.
  public var onChordEnd: (() -> Void)?
  private lazy var chord: ChordGate = {
    let gate = ChordGate()
    gate.onForward = { [weak self] code, phase in self?.emitKey(code, phase) }
    gate.onChord = { [weak self] in self?.onChord?() }
    gate.onChordEnd = { [weak self] in self?.onChordEnd?() }
    return gate
  }()

  /// A Simulator or phone: drawn in its body, with touches instead of a mouse.
  public var deviceBody: DeviceBody? {
    didSet { needsLayout = true }
  }
  /// The other Mac's cursor over the picture; nil shows the arrow (a device, or a shape not yet seen).
  public var remoteCursor: NSCursor? {
    didSet {
      window?.invalidateCursorRects(for: self)
      // Cursor rects apply on the next move; a shape that changes under a still pointer shows now.
      if let window, window.isKeyWindow, bounds.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil)) {
        (remoteCursor ?? .arrow).set()
      }
    }
  }
  /// Held keys repeat on the other Mac (its desktop); a Simulator or phone repeats them itself.
  public var forwardsRepeats = true
  /// Non-modifier keys down on the other Mac, so leaving the window lets go of them too.
  private var heldKeys: Set<UInt16> = []
  /// Touches instead of a mouse (a device's screen); `touchWheel` keeps the wheel (a phone scrolls).
  public var touchMode = false
  public var touchWheel = false
  private let bezel = CAShapeLayer()
  private var frameLayout: DeviceFrameLayout?

  private let rdpLayer = CALayer()
  func showRdp(_ image: CGImage?) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if let image {
      pictureSize = CGSize(width: image.width, height: image.height)
      rdpLayer.frame = bounds
    }
    if image == nil { display.sampleBufferRenderer.flush(removingDisplayedImage: true) }
    rdpLayer.contents = image
    display.isHidden = image != nil
    CATransaction.commit()
  }

  let display = AVSampleBufferDisplayLayer()

  /// AVFoundation decodes asynchronously. Enqueued frames alone cannot tell us about playback drops.
  func readPlayback(_ completion: @escaping @MainActor (StreamStats.Playback?) -> Void) {
    guard #available(macOS 14.4, *) else { completion(nil); return }
    display.sampleBufferRenderer.loadVideoPerformanceMetrics { metrics in
      let sample = metrics.map {
        StreamStats.Playback(total: $0.totalNumberOfFrames, dropped: $0.numberOfDroppedFrames,
                             corrupt: $0.numberOfCorruptedFrames)
      }
      DispatchQueue.main.async { completion(sample) }
    }
  }
  /// The last picture, blurred and stretched to fill, over the stream while the window takes a new
  /// source's shape: no black bars while it resizes, whatever the new stream sends first.
  private let cover = CALayer()
  public private(set) var covered = false
  /// Room around the window in its picture (a menu's, for its shadow): drawn outside the view, so
  /// only the window shows.
  public var pictureInsets = NSEdgeInsets() { didSet { needsLayout = true } }
  private let builder = SampleBuilder()
  private var pictureSize = CGSize(width: 16, height: 10)
  private var pressedModifiers: Set<UInt16> = []
  /// What keys become on the other computer (RemoteView+KeyMapping).
  var keyMapper = KeyMapper()

  public override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.backgroundColor = NSColor.black.cgColor
    display.videoGravity = .resizeAspect
    display.frame = bounds
    bezel.fillColor = NSColor(white: 0.11, alpha: 1).cgColor
    bezel.strokeColor = NSColor(white: 0.32, alpha: 1).cgColor
    bezel.lineWidth = 1
    layer?.addSublayer(bezel)
    layer?.addSublayer(display)
    rdpLayer.contentsGravity = .resizeAspect
    rdpLayer.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]
    layer?.addSublayer(rdpLayer)
    cover.contentsGravity = .resizeAspectFill
    cover.masksToBounds = true
    cover.isHidden = true
    cover.zPosition = 10
    cover.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]
    layer?.addSublayer(cover)
    registerForDraggedTypes([.fileURL])
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  public override var acceptsFirstResponder: Bool { true }

  /// Whether the pointer is over the picture: only then are ⌘ shortcuts (and the system's, through
  /// the helper's tap) the other Mac's; outside they are this Mac's menus and screenshots.
  public var pointerInside = true
  /// The pointer came over the picture (true) or left it (false).
  public var onPointerInside: ((Bool) -> Void)?
  public override var isFlipped: Bool { false }

  public override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    cover.frame = bounds
    if let deviceBody {
      let layout = DeviceFrameLayout.fit(deviceBody, unfolded: DeviceFrameLayout.unfolded(deviceBody, picture: pictureSize),
                                         in: bounds.insetBy(dx: 12, dy: 12))
      frameLayout = layout
      bezel.path = layout.path
      bezel.isHidden = false
      display.frame = layout.screen
      display.cornerRadius = layout.screenRadius
      display.masksToBounds = true
      display.videoGravity = .resize
    } else {
      frameLayout = nil
      bezel.isHidden = true
      display.frame = pictureFrame
      display.cornerRadius = 0
      display.masksToBounds = false
      display.videoGravity = windowId == nil ? .resizeAspect : .resize
    }
    display.mask?.frame = display.bounds
    CATransaction.commit()
  }

  public override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self))
    // Over the picture or not, also while another app is in front: the keys follow it when this
    // window comes back.
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }

  public override func mouseEntered(with event: NSEvent) { pointerMoved(inside: true) }
  public override func mouseExited(with event: NSEvent) {
    pointerMoved(inside: false)
    left(at: convert(event.locationInWindow, from: nil))
  }

  /// The pointer left at `point`. A quick move's last event here can be well short of the edge, and
  /// nothing past it arrives: the other pointer goes on to where this one crossed the edge, which is
  /// what brings out a Dock, taskbar or menu bar that hides there.
  private func left(at point: CGPoint) {
    guard windowId == nil, !touchMode, !draggingOut, !remoteLeftHeld, window.map(\.isKeyWindow) ?? true,
          let from = lastInView, let edge = EdgeExit.crossing(from: from, to: point, bounds: bounds),
          let p = mapper.normalized(edge) else { return }
    lastInView = nil
    lastOnPicture = p
    emit(.mouseMove(.init(x: p.x, y: p.y)))
  }
  /// Where the pointer last moved in this view.
  private var lastInView: CGPoint?

  private func pointerMoved(inside: Bool) {
    guard inside != pointerInside else { return }
    pointerInside = inside
    onPointerInside?(inside)
  }

  /// The frame on screen now (macOS 14.4 and later), for the home page's picture of this computer.
  public var displayedPicture: CVPixelBuffer? {
    guard #available(macOS 14.4, *) else { return nil }
    return display.sampleBufferRenderer.displayedPixelBuffer()
  }

  /// Covers the stream with its last picture, blurred. False when there is none to take.
  @discardableResult
  public func coverWithLastPicture() -> Bool {
    guard #available(macOS 14.4, *), let buffer = display.sampleBufferRenderer.displayedPixelBuffer() else { return false }
    let image = CIImage(cvPixelBuffer: buffer)
    let blurred = image.clampedToExtent().applyingGaussianBlur(sigma: max(12, image.extent.width / 80)).cropped(to: image.extent)
    guard let picture = Self.ciContext.createCGImage(blurred, from: image.extent) else { return false }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    cover.removeAllAnimations()
    cover.contents = picture
    cover.frame = bounds
    cover.opacity = 1
    cover.isHidden = false
    CATransaction.commit()
    covered = true
    return true
  }

  /// Fades the cover away, after `delay` (the window's resize).
  public func uncover(after delay: TimeInterval = 0) {
    guard covered else { return }
    covered = false
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self, !self.covered else { return }
      CATransaction.begin()
      CATransaction.setAnimationDuration(0.25)
      CATransaction.setCompletionBlock { [weak self] in
        guard let self, !self.covered else { return }
        self.cover.isHidden = true
        self.cover.contents = nil
      }
      self.cover.opacity = 0
      CATransaction.commit()
    }
  }

  private static let ciContext = CIContext()

  /// The picture's size in pixels, from the latest parameter sets.
  public var picture: CGSize { pictureSize }

  /// Shows one forwarded access unit. Call on the main thread.
  public func show(_ unit: ViewerLinkVideo) {
    guard let sample = builder.sample(for: unit) else {
      if !unit.key { onNeedKeyframe?() }
      return
    }
    if let dims = builder.dimensions {
      let next = CGSize(width: CGFloat(dims.width), height: CGFloat(dims.height))
      // A foldable opened or closed: its body changes with the picture.
      if next != pictureSize, deviceBody != nil { needsLayout = true }
      pictureSize = next
    }
    let renderer = display.sampleBufferRenderer
    if renderer.status == .failed {
      renderer.flush()
      onNeedKeyframe?()
      if !unit.key { return }
    }
    renderer.enqueue(sample)
    if unit.key { onKeyframe?(sample) }
  }

  // MARK: - Input

  var mapper: InputMapper {
    InputMapper(picture: windowId == nil ? pictureSize : pictureFrame.size, view: bounds.size,
                screen: frameLayout?.screen ?? (pictureFrame == bounds ? nil : pictureFrame))
  }

  /// Where the whole picture goes: the view, and the room around the window beyond it.
  private var pictureFrame: CGRect {
    CGRect(x: -pictureInsets.left, y: -pictureInsets.bottom, width: bounds.width + pictureInsets.left + pictureInsets.right,
           height: bounds.height + pictureInsets.top + pictureInsets.bottom)
  }

  private func point(_ event: NSEvent) -> CGPoint? { mapper.normalized(convert(event.locationInWindow, from: nil)) }

  func emit(_ message: InputMessage) { onInput?(message.aimed(at: windowId)) }

  private func inDragBand(_ event: NSEvent) -> Bool {
    localDragBand > 0 && convert(event.locationInWindow, from: nil).y >= bounds.height - localDragBand
  }

  private func button(_ event: NSEvent) -> InputMessage.Mouse.Button {
    switch event.type {
    case .rightMouseDown, .rightMouseUp: .right
    case .otherMouseDown, .otherMouseUp: .middle
    default: .left
    }
  }

  private func press(_ event: NSEvent, _ phase: PressPhase) {
    if touchMode {
      // One finger, the left button's; a press outside the screen touches nothing.
      guard event.type == .leftMouseDown || event.type == .leftMouseUp else { return }
      if phase == .down {
        guard let p = mapper.normalized(convert(event.locationInWindow, from: nil), clamp: false) else {
          RemoteWindow.log.info("touch: down outside the screen")
          return
        }
        RemoteWindow.log.info("touch: down at \(p.x, privacy: .public), \(p.y, privacy: .public)")
        touching = true
        emit(.touch(.init(phase: .down, points: [.init(x: p.x, y: p.y)])))
      } else if touching, let p = point(event) {
        touching = false
        emit(.touch(.init(phase: .up, points: [.init(x: p.x, y: p.y)])))
      }
      return
    }
    guard let p = point(event) else { return }
    lastOnPicture = p
    if phase == .down { chord.pointerPressed() }
    if button(event) == .left { remoteLeftHeld = phase == .down }
    emit(.mouse(.init(button: button(event), phase: phase, x: p.x, y: p.y)))
  }

  private var touching = false

  private func move(_ event: NSEvent) {
    if touchMode {
      // A drag is a finger moving; hovering touches nothing. It ends at the screen's edge.
      guard touching, event.type == .leftMouseDragged, let p = point(event) else { return }
      emit(.touch(.init(phase: .move, points: [.init(x: p.x, y: p.y)])))
      return
    }
    guard let p = point(event) else { return }
    lastOnPicture = p
    lastInView = convert(event.locationInWindow, from: nil)
    emit(.mouseMove(.init(x: p.x, y: p.y)))
  }

  public override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    // In the title bar: a click goes to the remote window (its buttons), a drag moves this one.
    if inDragBand(event) {
      pendingDown = event
      return
    }
    press(event, .down)
  }

  public override func mouseUp(with event: NSEvent) {
    // Let go outside without a drag taking over: Windows' button comes up where its pointer stayed.
    if draggingOut {
      onDragOutBack?()
      endDragOut()
      return
    }
    if let down = pendingDown {
      pendingDown = nil
      press(down, .down)
    }
    press(event, .up)
  }
  public override func rightMouseDown(with event: NSEvent) { press(event, .down) }
  public override func rightMouseUp(with event: NSEvent) { press(event, .up) }
  public override func otherMouseDown(with event: NSEvent) { press(event, .down) }
  public override func otherMouseUp(with event: NSEvent) { press(event, .up) }
  public override func mouseMoved(with event: NSEvent) {
    if onPointerMove?(event) == true { return }
    move(event)
  }
  public override func mouseDragged(with event: NSEvent) {
    if let down = pendingDown {
      let start = down.locationInWindow, now = event.locationInWindow
      guard hypot(now.x - start.x, now.y - start.y) > 3 else { return }
      pendingDown = nil
      window?.performDrag(with: down)
      return
    }
    if takeOverDrag {
      takeOverDrag = false
      remoteLeftHeld = false
      if let p = point(event) { emit(.mouse(.init(button: .left, phase: .up, x: p.x, y: p.y))) }
      onLocalDrag?()
      window?.performDrag(with: event)
      return
    }
    if onDragOut != nil, remoteLeftHeld {
      // Out of the window, not just the picture: inside it a move only reaches the picture's edge.
      if !bounds.contains(convert(event.locationInWindow, from: nil)) {
        dragOutEvent = event
        if !draggingOut {
          draggingOut = true
          onDragOut?()
        }
        return
      }
      if draggingOut {
        draggingOut = false
        dragOutEvent = nil
        onDragOutBack?()
      }
    }
    move(event)
  }
  public override func rightMouseDragged(with event: NSEvent) { move(event) }
  public override func otherMouseDragged(with event: NSEvent) { move(event) }

  public override func scrollWheel(with event: NSEvent) {
    if touchMode && !touchWheel { return }
    guard let p = point(event) else { return }
    // Pixels when the device has them (trackpad), lines otherwise, the way a browser reports deltas.
    let scale: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 16
    chord.pointerPressed()
    // A trackpad's phases let the other Mac bounce at an edge, coast, and swipe between pages.
    emit(.wheel(.init(dx: -event.scrollingDeltaX * scale, dy: -event.scrollingDeltaY * scale, x: p.x, y: p.y,
                      phase: Self.scrollPhase(event.phase), momentum: Self.momentum(event.momentumPhase))))
  }

  // Pinch, twist, two-finger double tap and swipe: the other Mac's apps zoom, rotate and go back.
  public override func magnify(with event: NSEvent) {
    gesture(event, .magnify, phase: Self.gesturePhase(event.phase), value: event.magnification)
  }
  public override func rotate(with event: NSEvent) {
    gesture(event, .rotate, phase: Self.gesturePhase(event.phase), value: Double(event.rotation))
  }
  public override func smartMagnify(with event: NSEvent) { gesture(event, .smartMagnify) }
  public override func swipe(with event: NSEvent) {
    gesture(event, .swipe, dx: event.deltaX, dy: event.deltaY)
  }

  private func gesture(_ event: NSEvent, _ kind: InputMessage.Gesture.Kind, phase: InputMessage.Gesture.Phase? = nil,
                       value: Double? = nil, dx: Double? = nil, dy: Double? = nil) {
    // A Simulator or a phone has no trackpad gestures to give them to.
    guard !touchMode, let p = point(event) else { return }
    chord.pointerPressed()
    emit(.gesture(.init(kind: kind, phase: phase, value: value, dx: dx, dy: dy, x: p.x, y: p.y)))
  }

  static func scrollPhase(_ phase: NSEvent.Phase) -> InputMessage.Wheel.Phase? {
    if phase.contains(.began) { return .began }
    if phase.contains(.changed) || phase.contains(.stationary) { return .changed }
    if phase.contains(.ended) { return .ended }
    if phase.contains(.cancelled) { return .cancelled }
    if phase.contains(.mayBegin) { return .mayBegin }
    return nil
  }

  static func momentum(_ phase: NSEvent.Phase) -> InputMessage.Wheel.Momentum? {
    if phase.contains(.began) { return .began }
    if phase.contains(.changed) || phase.contains(.stationary) { return .changed }
    if phase.contains(.ended) || phase.contains(.cancelled) { return .ended }
    return nil
  }

  static func gesturePhase(_ phase: NSEvent.Phase) -> InputMessage.Gesture.Phase? {
    switch scrollPhase(phase) {
    case .began: .began
    case .changed: .changed
    case .ended: .ended
    case .cancelled: .cancelled
    case .mayBegin, nil: nil
    }
  }

  public override func resetCursorRects() {
    addCursorRect(bounds, cursor: remoteCursor ?? .arrow)
  }

  public override func keyDown(with event: NSEvent) {
    // A shortcut no menu here took, with the pointer away from the picture: not the other Mac's.
    if !pointerInside, event.modifierFlags.contains(.command) { return }
    key(event, .down)
  }

  public override func keyUp(with event: NSEvent) {
    if !pointerInside, event.modifierFlags.contains(.command), !heldKeys.contains(event.keyCode) { return }
    key(event, .up)
  }

  public override func flagsChanged(with event: NSEvent) {
    let code = event.keyCode
    // The modifier's flag says whether it is down: a press seen while the view was away is not
    // remembered (its key up went elsewhere), so a toggle alone would read the let-go as a press.
    let flagSet = Self.flag(of: code).map { event.modifierFlags.contains($0) } ?? true
    let down = flagSet && !pressedModifiers.contains(code)
    if down { pressedModifiers.insert(code) } else if pressedModifiers.remove(code) == nil { return }
    key(event, down ? .down : .up)
  }

  private static func flag(of keyCode: UInt16) -> NSEvent.ModifierFlags? {
    switch keyCode {
    case 54, 55: .command
    case 58, 61: .option
    case 56, 60: .shift
    case 59, 62: .control
    case 63: .function
    case 57: .capsLock
    default: nil
    }
  }

  /// Menu shortcuts go to the remote Mac too; the items stay reachable with the mouse.
  public override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.firstResponder === self, pointerInside, keepsLocal?(event) != true else { return false }
    key(event, event.type == .keyUp ? .up : .down)
    return true
  }

  private func key(_ event: NSEvent, _ phase: PressPhase) {
    // isARepeat raises on a modifier's flagsChanged; only key downs repeat. One the helper caught and
    // handed over comes unflagged, under its own mark (RepostedKey).
    let repeating = (event.type == .keyDown && event.isARepeat) || event.cgEvent?.getIntegerValueField(.eventSourceUserData) == RepostedKey.repeatMark
    if event.type == .keyDown, repeating, !forwardsRepeats { return }
    guard let code = InputMapper.code(forKeyCode: event.keyCode) else { return }
    if event.type != .flagsChanged { syncModifiers(event.modifierFlags) }
    if event.type == .keyDown { heldKeys.insert(event.keyCode) } else if event.type == .keyUp { heldKeys.remove(event.keyCode) }
    syncCapsLock(event.modifierFlags.contains(.capsLock))
    chord.key(code, phase)
  }

  private static let modifierSides: [(NSEvent.ModifierFlags, left: UInt16, right: UInt16)] = [
    (.command, 55, 54), (.option, 58, 61), (.shift, 56, 60), (.control, 59, 62),
  ]

  /// A key's own flags are the truth (the Electron viewer's syncModifiers): synthesized keystrokes,
  /// such as a dictation tool's ⌘V, come with no press of their modifiers, and a modifier pressed
  /// before the window had focus never sent one here.
  private func syncModifiers(_ flags: NSEvent.ModifierFlags) {
    for (flag, left, right) in Self.modifierSides {
      let held = [left, right].filter { pressedModifiers.contains($0) }
      if flags.contains(flag), held.isEmpty {
        pressedModifiers.insert(left)
        if let code = InputMapper.code(forKeyCode: left) { emitKey(code, .down) }
      } else if !flags.contains(flag), !held.isEmpty {
        for keyCode in held {
          pressedModifiers.remove(keyCode)
          if let code = InputMapper.code(forKeyCode: keyCode) { emitKey(code, .up) }
        }
      }
    }
  }

  /// A key up AppKit does not deliver while ⌘ is held; the window's event monitor hands it over.
  public func forwardKeyUp(_ event: NSEvent) { key(event, .up) }

  /// Lets go of every key held when the window loses focus or the source changes, so none stays
  /// down on the remote.
  public func releaseKeys() {
    for keyCode in heldKeys.union(pressedModifiers) {
      if let code = InputMapper.code(forKeyCode: keyCode) { emitKey(code, .up) }
    }
    heldKeys = []
    pressedModifiers = []
    chord.reset()
  }
}
