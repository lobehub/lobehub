import AppKit
import StreamProtocol

/// The title bar's actions (the Electron viewer's ViewerActions) and what they change here.
extension RemoteWindow {
  private var syncKey: String { "lobehub.streaming.clipboard-sync.\(deviceId)" }

  /// Whether what is copied crosses over while this window is in front: off until switched on, per Mac.
  var clipboardSyncOn: Bool { UserDefaults.standard.bool(forKey: syncKey) }

  private var dockKey: String { "lobehub.streaming.keep-dock.\(deviceId)" }

  /// Whether the other Mac's Dock stays shown while its desktop is here: off until switched on, per Mac.
  var keepsDock: Bool { UserDefaults.standard.bool(forKey: dockKey) }

  func toggleDock() {
    let on = !keepsDock
    UserDefaults.standard.set(on, forKey: dockKey)
    send(["type": "show-dock", "enabled": on])
  }

  /// How keys cross to the publisher: ⌘ as Ctrl (or the Windows key) for a PC, as it is for a Mac.
  func applyKeyMapping(platform: String?) {
    bar.keyRoute = KeyRoute(local: .mac, remote: KeyboardKind(publisher: platform))
    bar.modifierMode = ModifierModePreference().read()
    view.setKeyMapping(route: bar.keyRoute, mode: bar.modifierMode)
    session.setRemotePlatform(platform)
  }

  func wireToolbar() {
    bar.clipboardSync = clipboardSyncOn
    toolbar.onSelect = { [weak self] source in
      guard let self else { return }
      if self.rdp != nil {
        self.endRdp()
        return
      }
      if source != self.showing { self.coverWhileSwitching() }
      self.send(["type": "select", "source": Self.json(source)])
    }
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
    toolbar.onModifierMode = { [weak self] mode in
      guard let self else { return }
      ModifierModePreference().write(mode)
      self.bar.modifierMode = mode
      self.view.setKeyMapping(route: self.bar.keyRoute, mode: mode)
      self.refreshToolbar()
    }
    toolbar.onPin = { [weak self] pinned in self?.window.level = pinned ? .floating : .normal }
    toolbar.onRdpScale = { [weak self] scale in self?.chooseRdpScale(scale) }
    toolbar.onAction = { [weak self] action in self?.perform(action) }
    // The Electron viewer's panel: bottom left, monospaced figures on the window's own material.
    statsLabel.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    statsLabel.textColor = .labelColor
    statsLabel.maximumNumberOfLines = 0
    statsLabel.lineBreakMode = .byWordWrapping
    statsLabel.translatesAutoresizingMaskIntoConstraints = false
    let panel = NSVisualEffectView()
    panel.material = .popover
    panel.state = .active
    panel.wantsLayer = true
    panel.layer?.cornerRadius = 8
    panel.isHidden = true
    panel.translatesAutoresizingMaskIntoConstraints = false
    panel.addSubview(statsLabel)
    view.addSubview(panel)
    statsPanel = panel
    NSLayoutConstraint.activate([
      statsLabel.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 8),
      statsLabel.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -8),
      statsLabel.topAnchor.constraint(equalTo: panel.topAnchor, constant: 6),
      statsLabel.bottomAnchor.constraint(equalTo: panel.bottomAnchor, constant: -6),
      panel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 8),
      panel.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -8),
      panel.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -16),
    ])
    refreshToolbar()
    installMenuBar()
  }

  /// The app's menu bar: the toolbar's actions with their shortcuts, and what every Mac app has.
  private func installMenuBar() {
    let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? window.title
    let menuBar = ViewerMenuBar(appName: name, hooks: .init(
      state: { [weak self] in
        guard let self else { return .init(statsShown: false, sound: false, clipboardSync: nil, pinned: false, live: false) }
        return .init(statsShown: self.bar.statsShown, sound: self.bar.sound, clipboardSync: self.bar.syncOffered ? self.bar.clipboardSync : nil,
                     pinned: self.toolbar.pinned, live: self.bar.live && !self.bar.windowsHost && self.rdp == nil,
                     fullScreen: self.inFullScreen, toolbarShown: self.toolbarShown,
                     keepDock: self.hostKeepsDock ? self.keepsDock : nil)
      },
      fit: { [weak self] in self?.perform(.fit) },
      toggleStats: { [weak self] in self?.perform(.stats) },
      toggleSound: { [weak self] in self?.perform(.sound) },
      sendClipboard: { [weak self] in self?.toolbar.onClipboardSend?() },
      fetchClipboard: { [weak self] in self?.toolbar.onClipboardFetch?() },
      toggleSync: { [weak self] in
        guard let self else { return }
        self.toolbar.onClipboardSync?(!self.clipboardSyncOn)
      },
      togglePin: { [weak self] in self?.toolbar.togglePin() },
      toggleToolbar: { [weak self] in self?.toggleToolbar() },
      remoteGesture: { [weak self] in self?.remoteGesture($0) },
      toggleDock: { [weak self] in self?.toggleDock() }))
    menuBar.install()
    self.menuBar = menuBar
  }

  func refreshToolbar() { toolbar.apply(bar) }

  private func perform(_ action: ViewerToolbarState.Action) {
    switch action {
    case .fit: fitToScreen()
    case .layers: toggleAllWindows()
    case .rdp: toggleRdp()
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
    if rdp != nil, rdpView.dynamic { fitRdpToScreen(); return }
    guard let sourcePixels, view.deviceBody == nil, !window.styleMask.contains(.fullScreen), !window.isZoomed,
          let screen = window.screen ?? NSScreen.main else { return }
    let titleBar = window.frame.height - window.contentRect(forFrameRect: window.frame).height
    // Remote Desktop's picture has the pixels per point its scale gave it (Fast: one).
    let scale = rdp != nil ? rdpView.pixelsPerPoint : screen.backingScaleFactor
    let frame = ViewerWindowFit.fit(source: sourcePixels, scale: scale, titleBar: titleBar,
                                    current: window.frame, screen: screen.visibleFrame)
    // A tall source can fit only below the title bar's usual minimum width.
    window.minSize = NSSize(width: min(toolbar.minimumWidth, frame.width), height: 200)
    resize(to: frame)
  }

  /// To `frame` from where the window is, animated while it is on screen. setFrame(_:display:animate:)
  /// no longer animates on macOS 27: it lands at once.
  func resize(to frame: NSRect) {
    guard window.isVisible, window.frame != frame else {
      window.setFrame(frame, display: true)
      return
    }
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.25
      context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      context.allowsImplicitAnimation = true
      window.animator().setFrame(frame, display: true)
    }
  }

  private func clipboardDone(_ text: String) {
    bar.clipboardBusy = false
    refreshToolbar()
    showToast(text)
  }

  private func showStats(_ shown: Bool) {
    statsPanel?.isHidden = !shown
    statsTimer?.invalidate()
    statsTimer = nil
    statsGeneration += 1
    previousPlayback = nil
    guard shown else { return }
    lastStatsTime = ProcessInfo.processInfo.systemUptime
    framesThisSecond = 0
    bytesThisSecond = 0
    updateStats()
    statsTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.updateStats() }
  }

  private func updateStats() {
    var stats = StreamStats()
    stats.codec = codecShown
    stats.width = Int(sourcePixels?.width ?? 0)
    stats.height = Int(sourcePixels?.height ?? 0)
    let now = ProcessInfo.processInfo.systemUptime
    let seconds = now - lastStatsTime
    lastStatsTime = now
    func rate(_ count: Int) -> Int { seconds > 0.1 ? Int((Double(count) / seconds).rounded()) : 0 }
    stats.fps = rate(framesThisSecond)
    if let rdp {
      stats.receivedBps = rate((rdp.pipe.takeReceivedBytes() + (rdp.datagrams?.takeReceivedBytes() ?? 0)) * 8)
      stats.isRdp = true
    } else {
      stats.receivedBps = framesShown > 0 ? rate(bytesThisSecond * 8) : nil
      stats.encoder = encoder
    }
    stats.network = network
    stats.link = route ?? encoder?.link?.rawValue
    stats.rttMs = rttMs
    stats.received = unitsReceived
    if let audio = session.takeAudioCounts() {
      stats.audioPlayed = rate(audio.played)
      stats.audioDropped = audio.dropped
    }
    framesThisSecond = 0
    bytesThisSecond = 0
    statsGeneration += 1
    let generation = statsGeneration
    let snapshot = stats
    guard rdp == nil, framesShown > 0 else {
      previousPlayback = nil
      statsLabel.stringValue = snapshot.lines.joined(separator: "\n")
      return
    }
    view.readPlayback { [weak self] counters in
      guard let self, self.statsGeneration == generation else { return }
      var current = snapshot
      current.playback = counters?.since(self.previousPlayback)
      self.previousPlayback = counters
      self.statsLabel.stringValue = current.lines.joined(separator: "\n")
    }
  }
}
