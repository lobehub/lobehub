import AppKit
import AVFoundation
import StreamLink
import StreamProtocol

/// The remote picture in a layer-backed view, and the local pointer and keys over it as wire input.
/// Keys go to the remote Mac, menu shortcuts included (they stay reachable with the mouse).
public final class RemoteView: NSView {
  public var onInput: ((InputMessage) -> Void)?
  /// The picture failed to decode: a keyframe starts it again.
  public var onNeedKeyframe: (() -> Void)?
  /// Files dropped on the picture, and where (0..1 from the top left).
  public var onDropFiles: (([URL], CGPoint) -> Void)?

  /// Set for one streamed window (a fusion window): input carries it, the picture fills the view
  /// (the window is the picture's size), and a drag starting in the top `localDragBand` points moves
  /// this local window instead of the remote one.
  public var windowId: Int? {
    didSet { display.videoGravity = windowId == nil ? .resizeAspect : .resize }
  }
  public var localDragBand: CGFloat = 0
  private var pendingDown: NSEvent?
  /// ⌥⌘ held alone: the outline mode (whole screen) or Put Back (a fusion window).
  public var onChord: (() -> Void)?
  private lazy var chord: ChordGate = {
    let gate = ChordGate()
    gate.onForward = { [weak self] code, phase in self?.emit(.key(.init(code: code, phase: phase))) }
    gate.onChord = { [weak self] in self?.onChord?() }
    return gate
  }()

  private let display = AVSampleBufferDisplayLayer()
  private let builder = SampleBuilder()
  private var pictureSize = CGSize(width: 16, height: 10)
  private var pressedModifiers: Set<UInt16> = []

  public override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.backgroundColor = NSColor.black.cgColor
    display.videoGravity = .resizeAspect
    display.frame = bounds
    layer?.addSublayer(display)
    registerForDraggedTypes([.fileURL])
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  public override var acceptsFirstResponder: Bool { true }
  public override var isFlipped: Bool { false }

  public override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    display.frame = bounds
    CATransaction.commit()
  }

  public override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self))
  }

  /// The picture's size in pixels, from the latest parameter sets.
  public var picture: CGSize { pictureSize }

  /// Shows one forwarded access unit. Call on the main thread.
  public func show(_ unit: ViewerLinkVideo) {
    guard let sample = builder.sample(for: unit) else {
      if !unit.key { onNeedKeyframe?() }
      return
    }
    if let dims = builder.dimensions { pictureSize = CGSize(width: CGFloat(dims.width), height: CGFloat(dims.height)) }
    let renderer = display.sampleBufferRenderer
    if renderer.status == .failed {
      renderer.flush()
      onNeedKeyframe?()
      if !unit.key { return }
    }
    renderer.enqueue(sample)
  }

  // MARK: - Input

  private var mapper: InputMapper { InputMapper(picture: windowId == nil ? pictureSize : bounds.size, view: bounds.size) }

  private func point(_ event: NSEvent) -> CGPoint? { mapper.normalized(convert(event.locationInWindow, from: nil)) }

  private func emit(_ message: InputMessage) { onInput?(message.aimed(at: windowId)) }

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
    guard let p = point(event) else { return }
    if phase == .down { chord.pointerPressed() }
    emit(.mouse(.init(button: button(event), phase: phase, x: p.x, y: p.y)))
  }

  private func move(_ event: NSEvent) {
    guard let p = point(event) else { return }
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
  public override func mouseMoved(with event: NSEvent) { move(event) }
  public override func mouseDragged(with event: NSEvent) {
    if let down = pendingDown {
      let start = down.locationInWindow, now = event.locationInWindow
      guard hypot(now.x - start.x, now.y - start.y) > 3 else { return }
      pendingDown = nil
      window?.performDrag(with: down)
      return
    }
    move(event)
  }
  public override func rightMouseDragged(with event: NSEvent) { move(event) }
  public override func otherMouseDragged(with event: NSEvent) { move(event) }

  public override func scrollWheel(with event: NSEvent) {
    guard let p = point(event) else { return }
    // Pixels when the device has them (trackpad), lines otherwise, the way a browser reports deltas.
    let scale: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 16
    chord.pointerPressed()
    emit(.wheel(.init(dx: -event.scrollingDeltaX * scale, dy: -event.scrollingDeltaY * scale, x: p.x, y: p.y)))
  }

  public override func keyDown(with event: NSEvent) { key(event, .down) }
  public override func keyUp(with event: NSEvent) { key(event, .up) }

  public override func flagsChanged(with event: NSEvent) {
    let code = event.keyCode
    let down = !pressedModifiers.contains(code)
    if down { pressedModifiers.insert(code) } else { pressedModifiers.remove(code) }
    key(event, down ? .down : .up)
  }

  /// Menu shortcuts go to the remote Mac too; the items stay reachable with the mouse.
  public override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.firstResponder === self else { return false }
    key(event, event.type == .keyUp ? .up : .down)
    return true
  }

  private func key(_ event: NSEvent, _ phase: PressPhase) {
    // isARepeat raises on a modifier's flagsChanged; only key downs repeat.
    if event.type == .keyDown, event.isARepeat { return }
    guard let code = InputMapper.code(forKeyCode: event.keyCode) else { return }
    chord.key(code, phase)
  }

  /// A key up AppKit does not deliver while ⌘ is held; the window's event monitor hands it over.
  public func forwardKeyUp(_ event: NSEvent) { key(event, .up) }

  // MARK: - Dropping files

  public override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    fileURLs(sender).isEmpty ? [] : .copy
  }

  public override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    fileURLs(sender).isEmpty ? [] : .copy
  }

  public override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    let urls = fileURLs(sender)
    guard !urls.isEmpty, let p = mapper.normalized(convert(sender.draggingLocation, from: nil)) else { return false }
    onDropFiles?(urls, p)
    return true
  }

  private func fileURLs(_ sender: NSDraggingInfo) -> [URL] {
    (sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
  }

  /// Lets go of every modifier held when the window loses focus, so none stays down on the remote.
  public func releaseModifiers() {
    for keyCode in pressedModifiers { if let code = InputMapper.code(forKeyCode: keyCode) { emit(.key(.init(code: code, phase: .up))) } }
    pressedModifiers = []
  }
}
