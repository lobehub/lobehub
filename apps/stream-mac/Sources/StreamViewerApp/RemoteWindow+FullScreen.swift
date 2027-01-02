import AppKit
import StreamProtocol

/// Full screen gives the whole screen to the other Mac: this Mac's menu bar and Dock stay away, and
/// the toolbar lies over the picture only when asked for (TopEdgePush, ⌃⌘T), going again a second
/// after the pointer leaves it.
extension RemoteWindow {
  static let toolbarHideDelay: TimeInterval = 1
  /// How long the toolbar takes to slide down or back up.
  static let toolbarSlide: TimeInterval = 0.25

  var inFullScreen: Bool { window.styleMask.contains(.fullScreen) }
  /// Shown, or on its way down; not while it slides away.
  var toolbarShown: Bool { toolbarSlidingTo ?? (window.toolbar?.isVisible ?? false) }

  public func window(_ window: NSWindow, willUseFullScreenPresentationOptions proposed: NSApplication.PresentationOptions = [])
    -> NSApplication.PresentationOptions {
    FullScreenChrome.presentation(notched: (window.screen?.safeAreaInsets.top ?? 0) > 0)
  }

  public func windowDidEnterFullScreen(_ notification: Notification) {
    // Laid over the picture rather than above it, the toolbar comes and goes without moving it.
    window.styleMask.insert(.fullSizeContentView)
    showToolbar(false)
    updateSystemKeys()
    watchTopBand()
  }

  public func windowWillExitFullScreen(_ notification: Notification) {
    topBandWatch?.invalidate()
    topBandWatch = nil
    cancelToolbarHide()
    topEdge = TopEdgePush()
    toolbarSlidingTo = nil
    if let bar = window.standardWindowButton(.closeButton)?.window { bar.alphaValue = 1 }
    window.styleMask.remove(.fullSizeContentView)
    window.toolbar?.isVisible = true
  }

  public func windowDidExitFullScreen(_ notification: Notification) { updateSystemKeys() }

  /// The other Mac's spaces, Mission Control or App Exposé: a Dock swipe taken in full screen, or the
  /// View menu.
  func remoteGesture(_ kind: InputMessage.Gesture.Kind) { remoteGesture(.init(kind: kind, x: 0.5, y: 0.5)) }

  func remoteGesture(_ gesture: InputMessage.Gesture) {
    guard state == "connected", !bar.windowsHost, rdp == nil else { return }
    view.emit(.gesture(gesture))
  }

  func toggleToolbar() {
    guard inFullScreen else { return }
    showToolbar(!toolbarShown)
  }

  func showToolbar(_ shown: Bool) {
    cancelToolbarHide()
    topEdge = TopEdgePush()
    guard let toolbar = window.toolbar, toolbarShown != shown else { return }
    slideToolbar(toolbar, shown: shown)
  }

  /// In full screen AppKit keeps the title bar and toolbar in a window of their own above this one,
  /// pinned to the top: what it holds slides down from above (fading in) and back up, rather than
  /// appearing at once.
  private func slideToolbar(_ toolbar: NSToolbar, shown: Bool) {
    if shown { toolbar.isVisible = true }
    guard let bar = window.standardWindowButton(.closeButton)?.window, bar !== window, let content = titlebarContainer() else {
      toolbar.isVisible = shown
      return
    }
    // Where it rests, once AppKit has laid it out; a slide turned around midway keeps the first one's.
    if toolbarSlidingTo == nil {
      bar.layoutIfNeeded()
      toolbarRest = content.frame.origin
    }
    let rest = toolbarRest ?? content.frame.origin
    let up = (content.superview?.isFlipped ?? false) ? -content.frame.height : content.frame.height
    let away = NSPoint(x: rest.x, y: rest.y + up)
    if shown, toolbarSlidingTo == nil {
      content.setFrameOrigin(away)
      bar.alphaValue = 0
    }
    toolbarSlidingTo = shown
    NSAnimationContext.runAnimationGroup({ context in
      context.duration = Self.toolbarSlide
      context.timingFunction = CAMediaTimingFunction(name: shown ? .easeOut : .easeIn)
      content.animator().setFrameOrigin(shown ? rest : away)
      bar.animator().alphaValue = shown ? 1 : 0
    }, completionHandler: { [weak self] in
      // A later slide took over.
      guard let self, self.toolbarSlidingTo == shown else { return }
      self.toolbarSlidingTo = nil
      if !shown {
        toolbar.isVisible = false
        content.setFrameOrigin(rest)
        bar.alphaValue = 1
      }
    })
  }

  /// The view holding the title bar and toolbar (AppKit's NSTitlebarContainerView).
  private func titlebarContainer() -> NSView? {
    var view = window.standardWindowButton(.closeButton)?.superview
    while let current = view, !current.className.contains("TitlebarContainer") { view = current.superview }
    return view
  }

  /// A pointer move in full screen. True when it is this window's own, over the toolbar lying on the
  /// picture, so the other Mac's pointer stays where it was.
  func fullScreenPointerMoved(_ event: NSEvent) -> Bool {
    guard inFullScreen else { return false }
    let y = view.convert(event.locationInWindow, from: nil).y, top = view.bounds.maxY
    guard toolbarShown else {
      if topEdge.moved(atTop: y >= top - 1, upward: -event.deltaY, nowMs: event.timestamp * 1000) { showToolbar(true) }
      return false
    }
    let band = top - window.contentLayoutRect.maxY
    if y >= top - band - 24 {
      cancelToolbarHide()
      return y >= top - band
    }
    if toolbarHide == nil {
      // A timer in the default mode waits while one of the toolbar's menus is open.
      let timer = Timer(timeInterval: Self.toolbarHideDelay, repeats: false) { [weak self] _ in
        guard let self else { return }
        self.toolbarHide = nil
        if self.inFullScreen { self.showToolbar(false) }
      }
      RunLoop.main.add(timer, forMode: .default)
      toolbarHide = timer
    }
    return false
  }

  /// Under a notch the band above the window gets no pointer events: it is watched instead, and the
  /// toolbar stays while the pointer is there (this Mac's menu bar is showing in it).
  private func watchTopBand() {
    topBandWatch?.invalidate()
    topBandWatch = nil
    guard (window.screen?.safeAreaInsets.top ?? 0) > 0 else { return }
    let timer = Timer(timeInterval: 0.1, repeats: true) { [weak self] _ in
      guard let self, self.inFullScreen, self.window.isKeyWindow else { return }
      guard FullScreenChrome.inBand(pointerY: NSEvent.mouseLocation.y, windowTop: self.window.frame.maxY) else { return }
      if self.toolbarShown { self.cancelToolbarHide() } else { self.showToolbar(true) }
    }
    RunLoop.main.add(timer, forMode: .common)
    topBandWatch = timer
  }

  private func cancelToolbarHide() {
    toolbarHide?.invalidate()
    toolbarHide = nil
  }
}
