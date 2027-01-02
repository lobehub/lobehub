import AppKit
import StreamLink
import StreamPublisher

/// The weak-network hints (NetworkHint): the network read once a second, and at most once per window
/// a popover under the toolbar item that would help.
extension RemoteWindow: NSPopoverDelegate {
  func watchNetwork() {
    networkTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.readNetwork() }
  }

  /// The helper's stats, with each pong; the stream encoder's share of its ceiling while it is shown.
  func networkStats(_ message: ViewerLinkMessage) {
    let share = rdp == nil ? encoder.flatMap { report in
      report.ceiling.flatMap { $0 > 0 ? Double(report.bitrate) / Double($0) : nil }
    } : nil
    networkWatch.stats(rttMs: message.rttMs, encoderShare: share, now: ProcessInfo.processInfo.systemUptime)
  }

  private func readNetwork() {
    let reading = networkWatch.take(now: ProcessInfo.processInfo.systemUptime)
    if let reading {
      Self.log.debug("network: rtt \(reading.rttMs ?? -1, privacy: .public) late \(reading.sincePong ?? 0, privacy: .public) encoder \(reading.encoderShare ?? -1, privacy: .public)")
    }
    guard let hint = networkWatch.feed(reading, hint: hintThatHelps) else { return }
    Self.log.notice("network: slow, hinting \(String(describing: hint), privacy: .public)")
    show(hint)
  }

  /// The hint that could help now, while its popover has a toolbar item to show under.
  private var hintThatHelps: NetworkHint? {
    guard state == "connected", window.isVisible, window.occlusionState.contains(.visible), window.attachedSheet == nil,
          hintPopover == nil, toolbarShown else { return nil }
    if rdp != nil {
      let signedIn = codecShown?.hasPrefix("RDP") == true
      return NetworkHint.rdpUdpHelps(rdpUp: signedIn, udpChosen: rdpLogin?.udp ?? true, trackOpen: rdpUdpOpen) ? .rdpUdp : nil
    }
    return framesShown > 0 && !waitingForDesktop && bar.sharpChosen ? .qualityAuto : nil
  }

  #if LOBEHUB_TEST_HOOKS
  /// Screenshots: a hint now, as a slow network would give it.
  public func previewHint(_ hint: NetworkHint) {
    closeHint()
    show(hint)
  }

  /// End-to-end runs: one of the open hint's buttons, as a click on it would.
  public func pressHint(primary: Bool) {
    guard let content = hintPopover?.contentViewController as? NetworkHintPopover else { return }
    primary ? content.onPrimary?() : content.onSecondary?()
  }
  #endif

  private func show(_ hint: NetworkHint) {
    let content: NetworkHintPopover
    let anchor: ViewerToolbarState.Action
    switch hint {
    case .rdpUdp:
      anchor = .rdp
      content = NetworkHintPopover(title: T("streaming.hint.slowTitle"), detail: T("streaming.hint.rdpUdp"),
                                   secondary: T("streaming.hint.later"), primary: T("streaming.hint.switchUdp"))
      content.onPrimary = { [weak self] in
        self?.closeHint()
        self?.switchRdpToUdp()
      }
      content.onSecondary = { [weak self] in self?.closeHint() }
    case .qualityAuto:
      anchor = .quality
      content = NetworkHintPopover(title: T("streaming.hint.slowTitle"), detail: T("streaming.hint.quality"),
                                   secondary: T("streaming.hint.openQuality"), primary: T("streaming.hint.qualityAuto"))
      content.onPrimary = { [weak self] in
        self?.closeHint()
        self?.useAutomaticDensity()
      }
      content.onSecondary = { [weak self] in self?.openQualityMenu() }
    }
    guard let item = toolbar.item(for: anchor) else { return }
    let popover = NSPopover()
    popover.behavior = .transient
    popover.contentViewController = content
    popover.delegate = self
    hintPopover = popover
    // Whoever is typing into the picture goes on doing so: showing moves the first responder.
    let responder = window.firstResponder
    popover.show(relativeTo: item)
    if window.firstResponder !== responder { window.makeFirstResponder(responder) }
    Self.log.debug("network: hint shown, window key \(self.window.isKeyWindow, privacy: .public), keys to the picture \(self.window.firstResponder === self.view, privacy: .public)")
  }

  public func popoverDidClose(_ notification: Notification) {
    if (notification.object as? NSPopover) === hintPopover { hintPopover = nil }
  }

  private func closeHint() {
    hintPopover?.close()
    hintPopover = nil
  }

  /// Sharp back to automatic; the resolution and bitrate ceilings chosen stay.
  private func useAutomaticDensity() {
    var quality = bar.quality
    quality.scale = nil
    toolbar.onQuality?(quality)
    showToast(T("streaming.hint.qualityAutoDone"))
  }

  /// The Picture Quality menu, where the popover pointed: at its top, under the toolbar item.
  private func openQualityMenu() {
    let frame = hintPopover?.contentViewController?.view.window?.frame
    closeHint()
    guard let frame else { return }
    toolbar.standaloneQualityMenu().popUp(positioning: nil, at: NSPoint(x: frame.midX - 24, y: frame.maxY), in: nil)
  }

  /// High Performance again over RDP-UDP, kept for this PC, into the same Windows session at the
  /// window's size: the sign-in that worked is still at hand.
  func switchRdpToUdp() {
    guard rdp != nil, var again = rdpLogin else { return }
    RdpUdpPreference(deviceId: deviceId).write(true)
    again.udp = true
    again.layout = RdpDisplay.layout(points: view.bounds.size, backing: window.backingScaleFactor,
                                     scale: RdpScalePreference(deviceId: deviceId).read())
    rdpUdpSwitching = true
    endRdp()
    setStatus(T("streaming.hint.rdpSwitching"))
    // As the fall back to TCP does: Windows lets go of the connection that ended first.
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.startRdp(again) }
  }
}
