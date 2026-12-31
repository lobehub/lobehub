import AppKit
import CoreMedia
import os
import StreamLink
import StreamProtocol

/// One remote window as a local one (design "融合窗口"): a titled window whose title bar is
/// transparent, its content the remote window's picture. This Mac draws the close, minimize and zoom
/// buttons, the shadow and the corners, as for any window of its own; a menu or panel of it is borderless. A drag on
/// the title bar moves it here; a resize here resizes the remote window; ⌘W closes the remote window.
public final class FusionWindow: NSObject, NSWindowDelegate {
  /// The window, taking keys even while borderless (a menu, a panel).
  final class Panel: NSWindow {
    var onCommandKey: ((String) -> Bool)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
      if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, let key = event.charactersIgnoringModifiers,
         onCommandKey?(key) == true { return true }
      return super.performKeyEquivalent(with: event)
    }
  }

  /// The remote title bar's height, where a drag moves the local window.
  static let titleBand: CGFloat = 28

  public let windowId: Int
  public let window: NSWindow
  public let view: RemoteView
  public var onInput: ((InputMessage) -> Void)?
  public var onResized: ((CGSize) -> Void)?
  public var onFocus: (() -> Void)?
  public var onCloseRemote: (() -> Void)?
  /// The zoom button: the remote window zooms, this one follows its frame.
  public var onZoomRemote: (() -> Void)?
  private var remoteButtons: CGRect?
  private var remoteBadge: CGRect?
  private var remoteRadius: Double?
  private let cover = BadgeCover()
  private var probing = false
  /// Where it starts (top left, screen points): where the window was in the viewer it was popped
  /// out of. Without one it goes where the window is on the other Mac's screen.
  public var startAt: CGPoint?
  /// Placed, waiting for its first picture before showing (an empty window would flash first).
  private var awaitingPicture = false
  /// Remote moves that were already under way when this window took over a drag.
  private var ignoreMovesUntil = Date.distantPast
  /// The title bar in use, and where each button goes (local points from the top left).
  private var titleBarStyle: FusionTitleBar.Style?
  private var buttonCenters: [CGPoint]?
  private var buttonWatchers: [NSObjectProtocol] = []
  /// ⌘Q: quit the remote app.
  public var onQuit: (() -> Void)?
  /// Put Back while ⌥⌘ is held: the window goes back to the other Mac's screen and this one closes.
  public var onPutBack: (() -> Void)?
  private lazy var putBack: NSButton = {
    let button = NSButton(title: String(localized: "Put Back"), target: self, action: #selector(putBackPressed))
    button.bezelStyle = .rounded
    button.controlSize = .large
    button.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(button)
    button.centerXAnchor.constraint(equalTo: view.centerXAnchor).isActive = true
    button.centerYAnchor.constraint(equalTo: view.centerYAnchor).isActive = true
    button.isHidden = true
    return button
  }()

  static let log = Logger(subsystem: "com.lobehub.remote", category: "fusion")

  /// Whether Put Back shows: only while ⌥⌘ is held.
  var putBackOffered: Bool { !putBack.isHidden }

  func offerPutBack(_ offered: Bool) {
    guard putBack.isHidden == offered else { return }
    putBack.isHidden = !offered
    Self.log.info("fusion: chord, Put Back \(offered ? "offered" : "hidden", privacy: .public)")
  }

  @objc private func putBackPressed() {
    Self.log.info("fusion: Put Back")
    putBack.isHidden = true
    onPutBack?()
  }
  public var onNeedKeyframe: (() -> Void)?
  /// The remote window's last frame (global points, top left), to follow its moves.
  private(set) var remoteFrame: WindowFrame?
  /// The window this one belongs to (a menu or popover of it), placed relative to it.
  private weak var parent: FusionWindow?

  /// Shows this one as part of `parent`: placed and moved with it, no title bar to drag.
  /// The window it is attached to, if it is a child (a panel, a menu, a badge).
  public var parentId: Int? { parent?.windowId }

  /// `root` and every window attached under it, children first: what goes when it is put back.
  public static func family(of root: Int, parents: [Int: Int]) -> [Int] {
    func depth(_ id: Int) -> Int? {
      var current = id, steps = 0
      while current != root {
        guard let next = parents[current], steps < 64 else { return nil }
        current = next
        steps += 1
      }
      return steps
    }
    let members = Set(parents.keys).union([root]).compactMap { id in depth(id).map { (id, $0) } }
    return members.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 < $1.0 }.map(\.0)
  }

  public func attach(to parent: FusionWindow) {
    self.parent = parent
    view.localDragBand = 0
    window.styleMask = [.borderless, .resizable]
    view.layer?.cornerRadius = 10
    view.layer?.masksToBounds = true
  }

  public init(windowId: Int, title: String) {
    self.windowId = windowId
    view = RemoteView(frame: NSRect(x: 0, y: 0, width: 640, height: 400))
    let panel = Panel(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                      backing: .buffered, defer: false)
    panel.titlebarAppearsTransparent = true
    panel.titleVisibility = .hidden
    panel.titlebarSeparatorStyle = .none
    // The green button zooms the remote window; full screen is not one of its states.
    panel.collectionBehavior.insert(.fullScreenNone)
    window = panel
    super.init()
    view.windowId = windowId
    view.localDragBand = Self.titleBand
    view.wantsLayer = true
    window.contentView = view
    cover.isHidden = true
    view.addSubview(cover)
    view.onKeyframe = { [weak self] sample in self?.probe(sample) }
    view.onLocalDrag = { [weak self] in self?.ignoreMovesUntil = Date().addingTimeInterval(0.5) }
    window.title = title
    window.hasShadow = true
    window.isOpaque = false
    window.backgroundColor = .clear
    window.delegate = self
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 160, height: 80)
    view.onInput = { [weak self] in self?.onInput?($0) }
    view.onNeedKeyframe = { [weak self] in self?.onNeedKeyframe?() }
    view.onChord = { [weak self] in
      // On a child the gesture is about the window it belongs to.
      guard let target = self.map({ $0.parent ?? $0 }) else { return }
      target.offerPutBack(true)
    }
    view.onChordEnd = { [weak self] in
      guard let target = self.map({ $0.parent ?? $0 }) else { return }
      target.offerPutBack(false)
    }
    panel.onCommandKey = { [weak self] key in
      switch key {
      case "w": self?.onCloseRemote?()
      case "q": self?.onQuit?()
      default: return false
      }
      return true
    }
  }

  public func show(_ unit: ViewerLinkVideo) {
    view.show(unit)
    if awaitingPicture, unit.key { present() }
  }

  private func present() {
    guard awaitingPicture else { return }
    awaitingPicture = false
    // A child (a panel, a badge) shows without taking the keyboard from its window.
    if parent == nil {
      window.makeKeyAndOrderFront(nil)
      window.makeFirstResponder(view)
    } else {
      window.orderFront(nil)
    }
  }

  private lazy var notice: NoticePill = {
    let pill = NoticePill()
    view.addSubview(pill)
    pill.centerXAnchor.constraint(equalTo: view.centerXAnchor).isActive = true
    pill.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -12).isActive = true
    pill.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -24).isActive = true
    return pill
  }()

  /// A line about the other Mac over the picture (someone is using it; no virtual display there);
  /// nil hides it. It never takes the pointer: clicks under it reach the window.
  public func setNotice(_ text: String?) {
    // A child (a menu, a panel) is too small to carry it; its window does.
    guard parent == nil, text != nil || view.subviews.contains(notice) else { return }
    notice.show(text)
  }

  /// Rounds this window as much as the remote one, so none of the picture's corners shows black.
  public func setCornerRadius(_ radius: Double) {
    remoteRadius = radius
    applyCornerRadius()
  }

  private static let setRadius = NSSelectorFromString("_setCornerRadius:")

  private func applyCornerRadius() {
    guard let remoteRadius else { return }
    let radius = CGFloat(remoteRadius) * view.bounds.width / max(1, remoteFrame?.width ?? view.bounds.width)
    if parent == nil, window.responds(to: Self.setRadius) {
      // AppKit's own corners (private, macOS 11+): the content, the border and the shadow all follow.
      typealias Setter = @convention(c) (AnyObject, Selector, Double) -> Void
      unsafeBitCast(window.method(for: Self.setRadius), to: Setter.self)(window, Self.setRadius, Double(radius))
    } else {
      view.layer?.cornerRadius = radius
      view.layer?.cornerCurve = .continuous
    }
    window.invalidateShadow()
  }

  /// The remote window's frame: the first places and sizes this window, later ones move it by as
  /// much as the remote one moved (an app moving its own window), and size it when not resizing here.
  /// The remote window's buttons (from its top left): this window's own go where they are (macOS
  /// hides them from the capture). The title bar colour is no longer needed: nothing is covered.
  /// `badge`: where macOS shows them while the window is captured (an app's own placement is undone
  /// meanwhile), what the cover goes over.
  public func showButtons(_ buttons: WindowFrame?, badge: WindowFrame? = nil) {
    remoteButtons = buttons.map { CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height) }
    remoteBadge = badge.map { CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height) }
    placeLights()
  }


  /// Reads a keyframe off the main thread: the title bar's colour beside the buttons, and the corners.
  private func probe(_ sample: CMSampleBuffer) {
    guard !probing, let remoteFrame else { return }
    probing = true
    let width = CGFloat(remoteFrame.width + pictureInsets.left + pictureInsets.right), buttons = parent == nil ? remoteBadge ?? remoteButtons : nil
    let inset = CGPoint(x: pictureInsets.left, y: pictureInsets.top)
    nonisolated(unsafe) let sample = sample
    DispatchQueue.global(qos: .utility).async {
      PictureProbe.decode(sample) { buffer in
        nonisolated(unsafe) let buffer = buffer
        let reading = buffer.map { PictureProbe.read($0, windowWidth: width, buttons: buttons, inset: inset) }
        DispatchQueue.main.async { [weak self] in self?.apply(reading, buttons: buttons) }
      }
    }
  }

  private func apply(_ reading: PictureProbe.Reading?, buttons: CGRect?) {
    probing = false
    guard let reading else { return }
    if let background = reading.backgroundColor, buttons == remoteBadge ?? remoteButtons { cover.color = NSColor(cgColor: background) }
    // The title bar's own appearance, so the buttons are drawn as the remote window's are.
    if let background = reading.background, parent == nil {
      window.appearance = NSAppearance(named: PictureProbe.isDark(background) ? .darkAqua : .aqua)
    }
    // The other Mac cannot measure while it records the window; the picture can.
    if let radius = reading.cornerRadius, remoteRadius != PictureProbe.clipRadius(radius) {
      Self.log.notice("fusion: corners \(radius) from the picture")
      setCornerRadius(PictureProbe.clipRadius(radius))
    }
    placeLights()
  }

  private func placeLights() {
    applyCornerRadius()
    cover.isHidden = true
    // A child (a menu, a panel) is borderless: no buttons.
    guard parent == nil, let remoteFrame, window.styleMask.contains(.titled) else { return }
    // A remote window without buttons (a borderless one) shows none here either.
    for kind in Self.buttonKinds { window.standardWindowButton(kind)?.isHidden = remoteButtons == nil }
    guard let remoteButtons else { return }
    let scale = view.bounds.width / max(1, remoteFrame.width)
    let badge = PictureProbe.cover(buttons: remoteBadge ?? remoteButtons)
    cover.frame = CGRect(x: badge.minX * scale, y: view.bounds.height - badge.maxY * scale, width: badge.width * scale, height: badge.height * scale)
    cover.isHidden = cover.color == nil
    let style = FusionTitleBar.style(buttons: remoteButtons, scale: scale)
    if titleBarStyle != style {
      titleBarStyle = style
      if let toolbarStyle = style.toolbarStyle {
        if window.toolbar == nil { window.toolbar = NSToolbar(identifier: "fusion") }
        window.toolbarStyle = toolbarStyle
      } else {
        window.toolbar = nil
      }
      watchButtons()
      Self.log.notice("fusion: title bar \(String(describing: style), privacy: .public) for buttons \(String(describing: remoteButtons), privacy: .public)")
    }
    buttonCenters = FusionTitleBar.centers(buttons: remoteButtons, scale: scale)
    window.contentView?.superview?.layoutSubtreeIfNeeded()
    pinButtons()
  }

  private static let buttonKinds: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]

  /// Puts each button on its remote one's centre. AppKit lays them out again on resizes, key and
  /// toolbar changes, so this runs again whenever one of them moves (as Electron's
  /// trafficLightPosition does).
  private func pinButtons() {
    guard let centers = buttonCenters, let content = window.contentView else { return }
    for (kind, center) in zip(Self.buttonKinds, centers) {
      guard let button = window.standardWindowButton(kind), let holder = button.superview else { continue }
      let point = holder.convert(CGPoint(x: center.x, y: content.bounds.height - center.y), from: content)
      let origin = CGPoint(x: (point.x - button.frame.width / 2).rounded(), y: (point.y - button.frame.height / 2).rounded())
      if abs(button.frame.minX - origin.x) > 0.25 || abs(button.frame.minY - origin.y) > 0.25 { button.setFrameOrigin(origin) }
    }
  }

  private func watchButtons() {
    buttonWatchers.forEach(NotificationCenter.default.removeObserver)
    buttonWatchers = Self.buttonKinds.compactMap { window.standardWindowButton($0) }.map { button in
      button.postsFrameChangedNotifications = true
      return NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification, object: button, queue: .main) { [weak self] _ in
        // After the layout pass that moved it.
        DispatchQueue.main.async { self?.pinButtons() }
      }
    }
  }

  /// Room around the window in its picture (a menu's, for its shadow), left out here.
  public var pictureInsets = NSEdgeInsets() { didSet { view.pictureInsets = pictureInsets } }

  /// The room around `content` in `frame`; none without one, or for one not inside it.
  static func contentInsets(frame: WindowFrame, content: WindowFrame?) -> NSEdgeInsets {
    guard let content else { return NSEdgeInsets() }
    let outer = CGRect(x: frame.x, y: frame.y, width: frame.width, height: frame.height)
    let inner = CGRect(x: content.x, y: content.y, width: content.width, height: content.height)
    guard outer.contains(inner), inner.width > 0, inner.height > 0 else { return NSEdgeInsets() }
    return NSEdgeInsets(top: inner.minY - outer.minY, left: inner.minX - outer.minX, bottom: outer.maxY - inner.maxY, right: outer.maxX - inner.maxX)
  }

  /// `frame` without the room around the window.
  static func inner(_ frame: WindowFrame, _ insets: NSEdgeInsets) -> WindowFrame {
    WindowFrame(x: frame.x + insets.left, y: frame.y + insets.top, width: frame.width - insets.left - insets.right,
                height: frame.height - insets.top - insets.bottom)
  }

  public func follow(_ frame: WindowFrame) {
    let frame = Self.inner(frame, pictureInsets)
    defer { remoteFrame = frame; placeLights() }
    guard let previous = remoteFrame else {
      place(frame)
      awaitingPicture = true
      // Shown with its first picture, or after a moment without one.
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.present() }
      return
    }
    var local = window.frame
    let moved = frame.x != previous.x || frame.y != previous.y
    // The other Mac moves the window under a press sent there: this one takes the drag over.
    if moved, parent == nil, view.remoteLeftHeld { view.takeOverRemoteDrag() }
    if Date() >= ignoreMovesUntil {
      local.origin.x += frame.x - previous.x
      local.origin.y -= frame.y - previous.y
    }
    if !window.inLiveResize {
      local.origin.y += local.height - frame.height
      local.size = CGSize(width: frame.width, height: frame.height)
    }
    window.setFrame(local, display: true)
  }

  public func close() {
    buttonWatchers.forEach(NotificationCenter.default.removeObserver)
    buttonWatchers = []
    window.delegate = nil
    window.close()
  }

  /// Where a remote frame goes on this Mac: the same place from the top left of the main screen,
  /// kept on screen.
  static func localFrame(_ frame: WindowFrame, screen: CGRect) -> CGRect {
    let width = min(frame.width, screen.width), height = min(frame.height, screen.height)
    let x = min(max(screen.minX + frame.x, screen.minX), screen.maxX - width)
    let y = min(max(screen.maxY - frame.y - height, screen.minY), screen.maxY - height)
    return CGRect(x: x, y: y, width: width, height: height)
  }

  /// Where a popped-out window starts: its top left where it was in the viewer, its own size, kept
  /// on that screen.
  static func anchoredFrame(_ frame: WindowFrame, at point: CGPoint, screen: CGRect) -> CGRect {
    let width = min(frame.width, screen.width), height = min(frame.height, screen.height)
    let x = min(max(point.x, screen.minX), screen.maxX - width)
    let y = min(max(point.y - height, screen.minY), screen.maxY - height)
    return CGRect(x: x, y: y, width: width, height: height)
  }

  /// Where a child goes here: as far from its parent's top left as it is there.
  static func childFrame(_ frame: WindowFrame, parentRemote: WindowFrame, parentLocal: CGRect) -> CGRect {
    CGRect(x: parentLocal.minX + frame.x - parentRemote.x, y: parentLocal.maxY - (frame.y - parentRemote.y) - frame.height,
           width: frame.width, height: frame.height)
  }

  private func place(_ frame: WindowFrame) {
    if let parent, let parentRemote = parent.remoteFrame {
      window.setFrame(Self.childFrame(frame, parentRemote: parentRemote, parentLocal: parent.window.frame), display: true)
      parent.window.addChildWindow(window, ordered: .above)
      return
    }
    if let at = startAt {
      startAt = nil
      let screen = (NSScreen.screens.first { $0.frame.contains(at) } ?? NSScreen.main)?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
      window.setFrame(Self.anchoredFrame(frame, at: at, screen: screen), display: true)
      return
    }
    let screen = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
    window.setFrame(Self.localFrame(frame, screen: screen), display: true)
  }

  // MARK: - NSWindowDelegate

  public func windowDidEndLiveResize(_ notification: Notification) { onResized?(window.frame.size) }
  public func windowDidResize(_ notification: Notification) { placeLights() }
  public func windowDidBecomeKey(_ notification: Notification) { onFocus?() }
  public func windowDidResignKey(_ notification: Notification) { view.releaseKeys() }

  public func windowShouldZoom(_ window: NSWindow, toFrame newFrame: NSRect) -> Bool {
    onZoomRemote?()
    return false
  }

  public func windowShouldClose(_ sender: NSWindow) -> Bool {
    onCloseRemote?()
    return false
  }
}
