import AppKit
import CRdp
import StreamProtocol
import StreamPublisher

extension RemoteWindow {
  func wireRdp() {
    link.onRdpAvailable = { [weak self] available in
      DispatchQueue.main.async {
        guard let self else { return }
        self.bar.rdpAvailable = available
        if !available { self.rdpUdpOpen = false; self.endRdp() }
        self.refreshToolbar()
      }
    }
    link.onRdpUdpOpen = { [weak self] in DispatchQueue.main.async { self?.rdpUdpOpen = true } }
  }

  /// The toolbar's high-performance toggle: into RDP (asking for the Windows sign-in), or back to the stream.
  func toggleRdp() {
    if rdp != nil { endRdp() } else { askForRdp() }
  }

  private func askForRdp() {
    guard bar.rdpAvailable, state == "connected", rdp == nil, window.attachedSheet == nil else { return }
    let dialog = NSAlert()
    dialog.messageText = T("streaming.rdp.login", ["name": window.title])
    dialog.informativeText = T("streaming.rdp.lock")
    let account = NSTextField()
    account.placeholderString = T("streaming.rdp.account")
    let password = NSSecureTextField()
    password.placeholderString = T("streaming.rdp.password")
    let clipboard = NSButton(checkboxWithTitle: T("streaming.rdp.clipboard"), target: nil, action: nil)
    let files = NSButton(checkboxWithTitle: T("streaming.rdp.folder"), target: nil, action: nil)
    let udpPreference = RdpUdpPreference(deviceId: deviceId)
    let udp = NSButton(checkboxWithTitle: T("streaming.rdp.udp"), target: nil, action: nil)
    udp.state = udpPreference.read() ? .on : .off
    let fpsPreference = RdpFrameRatePreference(deviceId: deviceId)
    let fps = NSButton(checkboxWithTitle: T("streaming.rdp.fps60"), target: nil, action: nil)
    fps.state = fpsPreference.read() ? .on : .off
    let fields = NSStackView(views: [account, password, clipboard, files, udp, fps])
    fields.orientation = .vertical
    fields.alignment = .leading
    fields.spacing = 8
    fields.frame = NSRect(x: 0, y: 0, width: 340, height: 178)
    account.widthAnchor.constraint(equalTo: fields.widthAnchor).isActive = true
    password.widthAnchor.constraint(equalTo: fields.widthAnchor).isActive = true
    dialog.accessoryView = fields
    dialog.addButton(withTitle: T("streaming.rdp.connect"))
    dialog.addButton(withTitle: T("streaming.files.cancel"))
    // The sign-in that worked before on this PC, else the account the PC named: Connect is all it takes.
    let filled = RdpCredentials.filled(saved: RdpCredentials.standard.saved(device: deviceId), offered: rdpAccount)
    account.stringValue = filled.account
    password.stringValue = filled.password
    dialog.window.initialFirstResponder = filled.account.isEmpty ? account : filled.password.isEmpty ? password : dialog.buttons[0]
    dialog.beginSheetModal(for: window) { [weak self] result in
      defer { password.stringValue = "" }
      guard let self, result == .alertFirstButtonReturn else { return }
      let user = account.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !user.isEmpty, !password.stringValue.isEmpty else {
        self.showToast(T("streaming.rdp.required"))
        return
      }
      udpPreference.write(udp.state == .on)
      fpsPreference.write(fps.state == .on)
      var folder: URL?
      if files.state == .on {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.message = T("streaming.rdp.choose")
        guard panel.runModal() == .OK, let chosen = panel.url else { return }
        folder = chosen
      }
      // The screen's size to start with; once Display Control is up the window's size drives it.
      let screen = (self.window.screen ?? NSScreen.main)?.visibleFrame.size ?? self.view.bounds.size
      let layout = RdpDisplay.initial(screen: screen, backing: self.window.backingScaleFactor,
                                      scale: RdpScalePreference(deviceId: self.deviceId).read())
      let login = RdpLogin(account: user, password: password.stringValue, drive: self.rdpTransferFolder(), folder: folder,
                           clipboard: clipboard.state == .on, udp: udp.state == .on, layout: layout)
      // Unticked asks for 30 too: a 60 this PC set for an earlier connection is taken back.
      self.rdpFrameRate.ask(fps: fps.state == .on ? 60 : 30, send: { [link = self.link] in link.send(.rdpFrameRate(.init(fps: $0))) },
                            after: { delay, work in DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work) }) { [weak self] in
        self?.startRdp(login)
      }
    }
  }

  /// The PC's answer to rdp-frame-rate: Remote Desktop connects now; false for any other control.
  func takeFrameRateAnswer(_ message: ControlMessage) -> Bool {
    guard case .rdpFrameRate = message else { return false }
    DispatchQueue.main.async { [weak self] in self?.rdpFrameRate.answered() }
    return true
  }

  private func confirmCertificate(_ fingerprint: String) -> Bool {
    let alert = NSAlert()
    alert.messageText = T("streaming.rdp.certificate", ["name": window.title])
    alert.informativeText = T("streaming.rdp.verify") + "\n\n" + fingerprint
    alert.addButton(withTitle: T("streaming.files.cancel"))
    alert.addButton(withTitle: T("streaming.rdp.trust"))
    return alert.runModal() == .alertSecondButtonReturn
  }

  func startRdp(_ login: RdpLogin) {
    guard bar.rdpAvailable, state == "connected", rdp == nil else { return }
    let udp = RdpUdpSetting.offers(allowed: login.udp, trackOpen: rdpUdpOpen)
    guard let client = RdpClient(send: link.sendRdp, sendDatagram: udp ? link.sendRdpUdp : nil) else {
      showToast(T("streaming.rdp.unavailable"))
      return
    }
    view.releaseKeys()
    view.remoteCursor = nil
    // Another picture, answered by another session: what was under the files is not any more.
    dropTargets.end()
    // Dropped files go to This PC › LobeHub while RDP is up, also from a PC the stream takes none from.
    view.registerForDraggedTypes([.fileURL])
    view.acceptsFiles = true
    session.setInStream(false)
    rdp = client
    takeRdpDragsOut(true)
    rdpView = RdpViewState(scale: RdpScalePreference(deviceId: deviceId).read(), pixelsPerPoint: login.layout.pixelsPerPoint,
                           streamPixels: sourcePixels)
    bar.rdpSharp = rdpView.scale == .sharp
    waitingForDesktop = false
    bar.rdpActive = true
    refreshToolbar()
    encoder = nil
    setStatus(T("streaming.rdp.connecting"))
    link.queue.async { [link, weak client] in
      link.onRdp = { [weak client] in client?.pipe.receive($0) }
      link.onRdpUdp = { [weak client] in client?.datagrams?.receive($0) }
    }
    var cancelled = false
    client.verify = { [weak self, weak client] fingerprint in
      guard let self, let client, self.rdp === client else { return false }
      cancelled = !self.confirmCertificate(fingerprint)
      return !cancelled && self.rdp === client
    }
    let clipboard = login.clipboard
    let signIn = RdpCredentials.Saved(account: login.account, password: login.password)
    let device = deviceId
    var received = false
    // RDP-UDP's tunnel carries the graphics now (FreeRDP's own state, not just a datagram seen).
    var udpActive = false
    client.onUdp = { [weak self, weak client] ready in
      guard let self, let client, self.rdp === client else { return }
      udpActive = ready
    }
    client.onFrame = { [weak self, weak client] frame in
      guard let self, let client, self.rdp === client else { return }
      self.view.showRdp(frame)
      self.framesThisSecond += 1
      self.unitsReceived += 1
      // The stats panel's transport: UDP once RDP-UDP carries something, else the TCP tunnel.
      self.codecShown = udpActive ? "RDP · UDP" : "RDP"
      if !received || self.sourcePixels != self.view.picture {
        self.sourcePixels = self.view.picture
        // Once the window drives the session's size, a new size is the window's own: it stays.
        if !self.rdpView.dynamic {
          self.window.contentAspectRatio = self.view.picture
          self.fitToScreen()
        }
      }
      if !received {
        received = true
        self.setStatus(nil)
        self.toolbar.show(title: T("streaming.rdp.mode"))
        if clipboard { self.syncRdpClipboard(client) }
      }
    }
    client.onDisplay = { [weak self, weak client] area in
      guard let self, let client, self.rdp === client else { return }
      self.rdpDisplay(area)
    }
    // Only once Windows says the desktop sign-in worked: next time the sheet comes filled. The first
    // picture can be Windows' own sign-in screen after a refused one.
    client.onSignedIn = { [weak self, weak client] in
      guard let self, let client, self.rdp === client else { return }
      RdpCredentials.standard.save(signIn, device: device)
    }
    client.onEnd = { [weak self, weak client] opened in
      guard let self, let client, self.rdp === client else { return }
      self.endRdp()
      switch RdpRecovery.after(endedByUdp: client.endedByUdp, failure: client.failure, shown: received, cancelled: cancelled,
                               resumes: self.rdpResumes, now: Date()) {
      case .overTcp:
        // As FreeRDP's own clients do: TCP only for the rest of this session, once Windows has let
        // go of the connection that ended (it drops a new one that comes during that teardown).
        self.rdpUdpOpen = false
        self.showToast(T("streaming.rdp.udpFallback"))
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.startRdp(login) }
        return
      case .resume:
        // Back into the same Windows session, at the window's size from the start, so no resize
        // follows the connection.
        self.rdpResumes.append(Date())
        self.showToast(T("streaming.rdp.driverRestart"))
        var again = login
        again.layout = RdpDisplay.layout(points: self.view.bounds.size, backing: self.window.backingScaleFactor,
                                         scale: RdpScalePreference(deviceId: device).read())
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.startRdp(again) }
        return
      case .none: break
      }
      if cancelled || received { return }
      guard opened else { self.showToast(T("streaming.rdp.unavailable")); return }
      let code = client.failure
      switch RdpFailure.from(code: code, name: code == 0 ? "" : String(cString: lh_rdp_error_name(code))) {
      case .password:
        // A kept password that no longer signs in (changed on the PC) is not offered again.
        if RdpCredentials.standard.saved(device: device) == signIn { RdpCredentials.standard.forget(device: device) }
        self.showToast(T("streaming.rdp.wrongPassword"))
      case .account: self.showToast(T("streaming.rdp.accountRefused"))
      case .certificate: self.showToast(T("streaming.rdp.certificateRefused"))
      case let .other(name) where !name.isEmpty: self.showToast(T("streaming.rdp.failedCode", ["code": name]))
      case .other: self.showToast(T("streaming.rdp.failed"))
      }
    }
    link.queue.async { client.start(login) }
  }

  func showWindowsCaptureRetry() {
    stage.show(.card(title: T("streaming.rdp.noPicture"), detail: T("streaming.rdp.resume"),
                     steps: [], actions: [.init(title: T("streaming.access.retry"), primary: true) { [weak self] in
                       self?.send(["type": "select", "source": ["kind": "display"]])
                     }]))
  }

  func endRdp() {
    guard let client = rdp else { return }
    view.releaseKeys()
    dropTargets.end()
    rdp = nil
    takeRdpDragsOut(false)
    link.queue.async { [link] in
      link.onRdp = nil
      link.onRdpUdp = nil
    }
    client.stop()
    rdpClipboard?.invalidate()
    rdpClipboard = nil
    view.acceptsFiles = bar.takesFiles
    if !bar.takesFiles { view.unregisterDraggedTypes() }
    rdpView.pending?.cancel()
    // The stream's picture has its own shape again.
    if let pixels = rdpView.streamPixels {
      sourcePixels = pixels
      window.contentAspectRatio = pixels
    }
    rdpView = RdpViewState()
    view.showRdp(nil)
    bar.rdpActive = false
    toolbar.show(title: window.title)
    refreshToolbar()
    let signedIn = codecShown?.hasPrefix("RDP") == true
    codecShown = nil
    waitingForDesktop = true
    setStatus(T(signedIn ? "streaming.rdp.ended" : "streaming.status.waitingPicture"))
    // Windows can leave the local session locked and unable to capture after RDP exits.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      guard let self, self.waitingForDesktop, self.state == "connected", self.rdp == nil else { return }
      self.showWindowsCaptureRetry()
    }
    session.setInStream(window.isKeyWindow && clipboardSyncOn)
    link.requestKeyframe()
  }
}
