import AppKit

/// How the window and a Remote Desktop session share a size. The session starts at the screen's
/// size; once Display Control is up the window takes any shape and the session follows it, 300 ms
/// after the window stops changing, at the chosen scale. Where Windows has no Display Control the
/// picture keeps its size and the window its shape, as before.
struct RdpViewState {
  var scale: RdpScale = .sharp
  /// The session's pixels per point of the window, at connect; what Fit sizes the window by.
  var pixelsPerPoint: CGFloat = 1
  /// The normal stream's picture size, to take its shape again afterwards.
  var streamPixels: CGSize?
  /// Display Control is up: the window drives the session's size.
  var dynamic = false
  /// The most pixels Windows takes in all, as it said.
  var area: UInt64?
  var sent: RdpLayout?
  var pending: DispatchWorkItem?
}

extension RemoteWindow {
  /// Display Control came up (`area`) or went away (nil).
  func rdpDisplay(_ area: UInt64?) {
    guard rdp != nil else { return }
    rdpView.area = area
    rdpView.dynamic = area != nil
    rdpView.sent = nil
    guard area != nil else { return }
    // No shape of its own any more: the picture is as wide and tall as the window.
    window.contentResizeIncrements = NSSize(width: 1, height: 1)
    scheduleRdpLayout(after: 0)
  }

  func scheduleRdpLayout(after delay: Double = 0.3) {
    guard rdp != nil, rdpView.dynamic else { return }
    rdpView.pending?.cancel()
    let work = DispatchWorkItem { [weak self] in self?.sendRdpLayout() }
    rdpView.pending = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  private func sendRdpLayout() {
    guard let rdp, rdpView.dynamic else { return }
    let layout = RdpDisplay.layout(points: view.bounds.size, backing: window.backingScaleFactor, scale: rdpView.scale, area: rdpView.area)
    guard layout != rdpView.sent else { return }
    rdpView.sent = layout
    rdpView.pixelsPerPoint = layout.pixelsPerPoint
    rdp.resize(layout) { [weak self] sent in
      // Display Control closed meanwhile: the next change tries again.
      if !sent, self?.rdpView.sent == layout { self?.rdpView.sent = nil }
    }
  }

  public func windowDidResize(_ notification: Notification) {
    guard rdp != nil, !window.inLiveResize else { return }
    scheduleRdpLayout()
  }

  public func windowDidEndLiveResize(_ notification: Notification) { scheduleRdpLayout() }

  /// To a screen of another scale: Sharp follows its pixels.
  public func windowDidChangeBackingProperties(_ notification: Notification) { scheduleRdpLayout() }

  /// The toolbar's Sharp or Fast, kept for this PC: now if Display Control is up, else from the
  /// next connection.
  func chooseRdpScale(_ scale: RdpScale) {
    RdpScalePreference(deviceId: deviceId).write(scale)
    bar.rdpSharp = scale == .sharp
    refreshToolbar()
    guard rdp != nil, scale != rdpView.scale else { return }
    rdpView.scale = scale
    if rdpView.dynamic { scheduleRdpLayout(after: 0) } else { showToast(T("streaming.rdp.scaleNextTime")) }
  }

  /// Fit while the window drives the session: as large as the screen allows (95%), at its shape.
  func fitRdpToScreen() {
    guard !window.styleMask.contains(.fullScreen), let screen = window.screen ?? NSScreen.main else { return }
    let titleBar = window.frame.height - window.contentRect(forFrameRect: window.frame).height
    let visible = screen.visibleFrame
    let frame = ViewerWindowFit.fit(source: CGSize(width: visible.width, height: max(1, visible.height - titleBar)), scale: 1,
                                    titleBar: titleBar, current: window.frame, screen: visible)
    resize(to: frame)
  }
}
