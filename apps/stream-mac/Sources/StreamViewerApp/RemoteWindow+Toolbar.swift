import AppKit
import StreamProtocol

/// The title bar's actions (the Electron viewer's ViewerActions) and what they change here.
extension RemoteWindow {
  private var syncKey: String { "lobehub.streaming.clipboard-sync.\(deviceId)" }

  /// Whether what is copied crosses over while this window is in front: off until switched on, per Mac.
  var clipboardSyncOn: Bool { UserDefaults.standard.bool(forKey: syncKey) }

  func wireToolbar() {
    bar.clipboardSync = clipboardSyncOn
    toolbar.onSelect = { [weak self] source in self?.send(["type": "select", "source": Self.json(source)]) }
    toolbar.onListWindows = { [weak self] in self?.send(["type": "list-windows"]) }
    toolbar.onDeviceButton = { [weak self] name in
      for phase in [PressPhase.down, .up] { self?.session.input(.button(.init(name: name, phase: phase))) }
    }
    toolbar.onPopOut = { [weak self] entry in
      guard let self, let bundleId = entry.bundleId else { return }
      self.link.popOut(windowId: entry.id, bundleId: bundleId, appName: entry.app, macName: self.window.title, at: self.screenTopLeft(of: entry))
    }
    toolbar.onQuality = { [weak self] quality in
      guard let self else { return }
      self.qualityStore.write(quality)
      self.bar.quality = quality
      self.refreshToolbar()
      self.send(["type": "quality"].merging(Self.json(quality)) { a, _ in a })
    }
    toolbar.onClipboardSend = { [weak self] in
      self?.bar.clipboardBusy = true
      self?.refreshToolbar()
      self?.session.sendClipboard { text in self?.clipboardDone(text) }
    }
    toolbar.onClipboardFetch = { [weak self] in
      self?.bar.clipboardBusy = true
      self?.refreshToolbar()
      self?.session.fetchClipboard { text in self?.clipboardDone(text) }
    }
    toolbar.onClipboardSync = { [weak self] on in
      guard let self else { return }
      UserDefaults.standard.set(on, forKey: self.syncKey)
      self.bar.clipboardSync = on
      self.refreshToolbar()
      if self.window.isKeyWindow { self.session.setInStream(on) }
    }
    toolbar.onPin = { [weak self] pinned in self?.window.level = pinned ? .floating : .normal }
    toolbar.onAction = { [weak self] action in self?.perform(action) }
    statsLabel.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
    statsLabel.textColor = .white
    statsLabel.drawsBackground = true
    statsLabel.backgroundColor = NSColor.black.withAlphaComponent(0.6)
    statsLabel.isHidden = true
    statsLabel.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(statsLabel)
    NSLayoutConstraint.activate([
      statsLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 8),
      statsLabel.topAnchor.constraint(equalTo: view.topAnchor, constant: 8),
    ])
    refreshToolbar()
  }

  func refreshToolbar() { toolbar.apply(bar) }

  private func perform(_ action: ViewerToolbarState.Action) {
    switch action {
    case .fit: fitToScreen()
    case .sound: send(["type": "audio", "enabled": !bar.sound])
    case .deviceFrame:
      bar.bodyShown.toggle()
      if bar.bodyShown, case let .simulator(udid) = showing, let body = bodies[udid] {
        view.deviceBody = body
        showBody(body, picture: view.picture)
      } else {
        view.deviceBody = nil
        if let sourcePixels { window.contentAspectRatio = sourcePixels }
        fitToScreen()
      }
      refreshToolbar()
    case .fold: send(["type": "hinge", "angle": bar.unfolded ? 0 : 180])
    case .stats:
      bar.statsShown.toggle()
      showStats(bar.statsShown)
      refreshToolbar()
    default: break
    }
  }

  /// The window at the picture's own size and shape, at most 95% of the screen (Fit to screen, and
  /// each new source).
  func fitToScreen() {
    guard let sourcePixels, view.deviceBody == nil, !window.styleMask.contains(.fullScreen), !window.isZoomed,
          let screen = window.screen ?? NSScreen.main else { return }
    let titleBar = window.frame.height - window.contentRect(forFrameRect: window.frame).height
    let frame = ViewerWindowFit.fit(source: sourcePixels, scale: screen.backingScaleFactor, titleBar: titleBar,
                                    current: window.frame, screen: screen.visibleFrame)
    // A tall source can fit only below the title bar's usual minimum width.
    window.minSize = NSSize(width: min(toolbar.minimumWidth, frame.width), height: 200)
    window.setFrame(frame, display: true, animate: window.isVisible)
  }

  private func clipboardDone(_ text: String) {
    bar.clipboardBusy = false
    refreshToolbar()
    showToast(text)
  }

  private func showStats(_ shown: Bool) {
    statsLabel.isHidden = !shown
    statsTimer?.invalidate()
    statsTimer = nil
    guard shown else { return }
    framesThisSecond = 0
    updateStats()
    statsTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.updateStats() }
  }

  private func updateStats() {
    let fps = framesThisSecond
    framesThisSecond = 0
    var lines: [String] = []
    if let sourcePixels { lines.append("\(Int(sourcePixels.width))×\(Int(sourcePixels.height)) · \(fps) fps") }
    if let encoder {
      let link = encoder.link.map { " · \($0.rawValue)" } ?? ""
      lines.append(String(format: "%.1f Mbps", Double(encoder.bitrate) / 1_000_000) + link)
    }
    statsLabel.stringValue = lines.isEmpty ? "—" : lines.joined(separator: "\n")
  }
}
