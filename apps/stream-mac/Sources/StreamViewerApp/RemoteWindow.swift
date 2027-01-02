import AppKit
import os
import MacMediaFacade
import StreamLink
import StreamProtocol
import StreamPublisher

/// One remote Mac in a window: opens it through the helper, says hello, streams its desktop or one
/// of its windows, and carries keys (system shortcuts included), clipboard, dropped files, sound and
/// unlocking. Connection state shows over the picture until frames arrive.
public final class RemoteWindow: NSObject, NSWindowDelegate {
  public let window: NSWindow
  public let view: RemoteView
  public let session: RemoteSession
  private let toast = NoticePill()
  let stage = StageOverlay()
  let toolbar: ViewerToolbar
  /// What the title bar shows; `refreshToolbar()` after changing it.
  var bar = ViewerToolbarState()
  let qualityStore: QualityPreference
  /// The picture's size in pixels, what Fit to screen sizes the window for.
  var sourcePixels: CGSize?
  let statsLabel = NSTextField(labelWithString: "")
  var statsPanel: NSView?
  var menuBar: ViewerMenuBar?
  var framesThisSecond = 0
  var bytesThisSecond = 0
  var unitsReceived = 0
  var codecShown: String?
  var network: ViewerLinkMessage.Network?
  var rttMs: Double?
  var statsTimer: Timer?
  var lastStatsTime = ProcessInfo.processInfo.systemUptime
  var statsGeneration = 0
  var previousPlayback: StreamStats.Playback?
  var encoder: ControlMessage.EncoderReport?
  /// Full screen: the push against the top edge that brings the toolbar, and its hiding again.
  var topEdge = TopEdgePush()
  var toolbarHide: Timer?
  var topBandWatch: Timer?
  /// The toolbar's slide under way: true down, false up.
  var toolbarSlidingTo: Bool?
  var toolbarRest: NSPoint?
  /// The system shortcuts: whether this window has asked the helper for them, what it still lacks,
  /// and whether the person dismissed the notice for this window.
  private var keysWanted = false
  private var gesturesWanted = false
  private var keysMissing: String?
  private var keysNoticeDismissed = false
  private var keysNotice: SystemKeysNotice?
  private let cursors = RemoteCursors()
  private var lastCursor: ControlMessage.Cursor?
  var waitingForDesktop = false
  var rdp: RdpClient?
  /// The sign-in the running RDP connection used (switching it to UDP reuses it).
  var rdpLogin: RdpLogin?
  /// A switch to UDP from the weak-network hint, till its tunnel carries the picture.
  var rdpUdpSwitching = false
  /// The weak-network hints: the readings and which were given (RemoteWindow+NetworkHint).
  var networkWatch = NetworkWatch()
  var networkTimer: Timer?
  var hintPopover: NSPopover?
  /// The PC opened the rdp-udp track for this session (asked for in the hello).
  var rdpUdpOpen = false
  /// When RDP came back by itself after Windows' display driver crashed (RdpRecovery).
  var rdpResumes: [Date] = []
  var rdpClipboard: Timer?
  var rdpView = RdpViewState()
  var rdpDrops = RdpDrops()
  let dropTargets = DropTargetPresenter()
  /// The account the PC named for its Remote Desktop sign-in (sources.rdpAccount).
  var rdpAccount: String?
  /// Asks the PC for the sign-in sheet's frame rate before Remote Desktop connects.
  let rdpFrameRate = RdpFrameRateAsk()
  var rdpDragOut: RdpDragOutState?
  var rdpDragOutNext = 0
  var rdpDragOutsInFlight: [Int: RdpDragOutState] = [:]
  /// The Mac's sources said it sends files dragged out of its picture.
  var hostDragsOut = false
  /// The Mac's sources said it can keep its Dock shown.
  var hostKeepsDock = false
  var pasteboardChange = 0
  let link: ViewerLinkClient
  let deviceId: String
  let relayOnly: Bool
  var framesShown = 0
  /// High Performance asked for before the stream was up (the home page's button, --rdp).
  var wantsRdp = false
  /// How the stream reached the other computer: lan, direct or relay.
  var route: String?
  /// The new source's size in pixels: its first picture of that size lifts the cover.
  var uncoverAt: CGSize?
  private var isClosed = false
  private var keyUpMonitor: Any?
  var unlockShown = false
  /// The password sheet, closed when the Mac is unlocked some other way.
  var unlockAlert: NSAlert?
  /// The Vault try and the typed password (RemoteWindow+Unlock), and the Vault read still awaited.
  var unlockFlow = UnlockFlow()
  var vaultRead = 0
  private var selectedOnce = false
  private var reopen = Reopen()
  /// The next try after a drop, and whether it waits for this Mac's network instead.
  private var pendingReopen: DispatchWorkItem?
  private var waitingForNetwork = false
  let networkWatch = NetworkWatch()
  private let outline = OutlineOverlay()
  static let log = Logger(subsystem: "com.lobehub.remote", category: "viewer")
  /// The window list asked for, to outline: held ⌥⌘ (`pointer`) or the toolbar (`all`).
  private var outlineAsked: OutlineOverlay.Mode?
  /// The display the last window list is of, for where its windows are on the picture.
  var listedDisplay: WindowFrame?
  var showing: StreamSource = .display
  /// Device bodies by udid: one may come before its picture is selected.
  var bodies: [String: DeviceBody] = [:]
  public private(set) var state = "opening"
  /// What the helper found of the Mac's identity in this session (RemoteWindow+Identity).
  var peerIdentity: (state: String, pairingCode: String?)?
  var unverifiedNoticeShown = false
  public var onEnded: ((String?) -> Void)?

  /// What to show first; the desktop unless asked (a Simulator opened from LobeHub).
  private var first: StreamSource

  public init(link: ViewerLinkClient, deviceId: String, name: String, relayOnly: Bool, first: StreamSource? = nil) {
    self.first = first ?? .display
    self.link = link
    self.deviceId = deviceId
    self.relayOnly = relayOnly
    session = RemoteSession(link: link)
    toolbar = ViewerToolbar(deviceName: name)
    qualityStore = QualityPreference(deviceId: deviceId)
    view = RemoteView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800))
    window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
    // RemoteWindow owns the window until ARC releases it, including while close callbacks drain.
    window.isReleasedWhenClosed = false
    window.title = name
    window.contentView = view
    window.delegate = self
    window.contentAspectRatio = NSSize(width: 16, height: 10)
    // macOS's own unified toolbar: the Mac's name as the title, what is shown and how as the subtitle.
    window.toolbar = toolbar.toolbar
    window.toolbarStyle = .unified
    window.titleVisibility = .visible
    toolbar.window = window
    window.center()
    view.addSubview(stage)
    view.addSubview(toast)
    NSLayoutConstraint.activate([
      stage.leadingAnchor.constraint(equalTo: view.leadingAnchor), stage.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      stage.topAnchor.constraint(equalTo: view.topAnchor), stage.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      toast.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      toast.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -16),
      toast.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -32),
    ])
    view.onInput = { [weak self] message in
      guard let self else { return }
      if let rdp {
        // Windows is dragging dropped files to where they were let go: the pointer stays put till then.
        if message.movesPointer, rdpDrops.holdsPointer(at: Date()) { return }
        if case let .key(key) = message, key.code == "KeyV", key.phase == .down { sendCopiedText() }
        rdp.input(message)
      } else if !waitingForDesktop {
        session.input(message)
      }
    }
    view.onNeedKeyframe = { [link] in link.requestKeyframe() }
    view.onPointerMove = { [weak self] event in self?.fullScreenPointerMoved(event) ?? false }
    view.keepsLocal = { [weak self] event in FullScreenKeys.staysLocal(event, fullScreen: self?.inFullScreen ?? false) }
    view.onDropFiles = { [weak self] urls, point in
      guard let self else { return }
      if self.rdp != nil { self.copyForRdp(urls, at: point) } else { self.session.drop(urls, x: point.x, y: point.y) }
    }
    outline.isHidden = true
    outline.frame = view.bounds
    outline.autoresizingMask = [.width, .height]
    view.addSubview(outline)
    outline.onDismiss = { [weak self] in
      guard let self else { return }
      self.window.makeFirstResponder(self.view)
      if self.bar.layersShown {
        self.bar.layersShown = false
        self.refreshToolbar()
      }
    }
    outline.onPopOut = { [weak self] entry in
      guard let self, let bundleId = entry.bundleId else { return }
      self.link.popOut(windowId: entry.id, bundleId: bundleId, appName: entry.app, macName: self.window.title, at: self.screenTopLeft(of: entry))
    }
    view.onChord = { [weak self] in
      // The outlines are of the whole screen's windows; every one of them is already up. A PC that
      // streams no single windows (before Windows 11 22H2) has none to pop out.
      guard let self, self.rdp == nil, case .display = self.showing, self.outline.isHidden, self.bar.windowPicker != .hidden else { return }
      self.outlineAsked = .pointer
      Self.log.info("outline: chord, asking for the windows")
      self.send(["type": "list-windows"])
    }
    view.onChordEnd = { [weak self] in
      guard let self else { return }
      if self.outlineAsked == .pointer { self.outlineAsked = nil }
      if self.outline.mode == .pointer, !self.outline.isHidden { self.outline.dismiss() }
    }
    wire()
  }

  /// The toolbar's All Windows: every window of the whole screen outlined, or hidden again.
  func toggleAllWindows() {
    if !outline.isHidden {
      outline.dismiss()
      return
    }
    guard case .display = showing, bar.windowPicker != .hidden else { return }
    outlineAsked = .all
    send(["type": "list-windows"])
  }

  /// Where `entry`'s top left is on this Mac's screen while the whole screen is shown: its popped-out
  /// window starts there. nil for another source, or a window list without the display.
  func screenTopLeft(of entry: WindowEntry) -> CGPoint? {
    guard case .display = showing, let frame = entry.frame, let display = listedDisplay else { return nil }
    let mapper = InputMapper(picture: view.picture, view: view.bounds.size)
    let rect = OutlineOverlay.rect(of: frame, display: display, picture: mapper.pictureRect)
    let onScreen = window.convertToScreen(view.convert(rect, to: nil))
    return CGPoint(x: onScreen.minX, y: onScreen.maxY)
  }

  /// `retrust`: opened from LobeHub's "compare digits and trust again" for this Mac.
  public func start(retrust: Bool = false) {
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(view)
    setStatus(T("streaming.status.connecting", ["name": window.title]))
    link.open(deviceId: deviceId, relayOnly: relayOnly, retrust: retrust)
    // AppKit sends no key up for a key pressed with ⌘ held; without it the key would stay down there.
    keyUpMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyUp) { [weak self] event in
      guard let self, event.window === self.window, self.window.firstResponder === self.view,
            event.modifierFlags.contains(.command) else { return event }
      self.view.forwardKeyUp(event)
      return nil
    }
  }

  private func wire() {
    // Closing the link locally also fires onClose. Check on the main queue so this covers
    // events already in flight when the user closed the window.
    let deliver: (@escaping @MainActor (RemoteWindow) -> Void) -> Void = { [weak self] action in
      DispatchQueue.main.async {
        guard let self, !self.isClosed else { return }
        action(self)
      }
    }
    networkWatch.onBack = { [weak self] in self?.networkMayBeBack() }
    link.onState = { state, reason in deliver { $0.stateChanged(state, reason) } }
    link.onControlOpen = { deliver { $0.hello() } }
    link.onControl = { control in deliver { $0.control(control) } }
    link.onVideo = { unit in deliver { $0.showVideo(unit) } }
    link.onClose = { deliver { $0.stateChanged("ended", "helper_gone") } }
    link.onStats = { message in
      deliver {
        $0.rttMs = message.rttMs
        $0.network = message.network
        $0.networkStats(message)
        if let route = message.link { $0.route = route }
      }
    }
    link.onLink = { route in deliver { $0.route = route } }
    link.onIdentity = { state, code in deliver { $0.identityChanged(state, code) } }
    link.onSystemKeys = { taken, missing in deliver { $0.systemKeysAnswered(taken, missing) } }
    link.onDockGesture = { gesture in deliver { $0.remoteGesture(gesture) } }
    link.onVaultPassword = { password in deliver { $0.vaultAnswered(password) } }
    link.onVaultSaved = { saved in deliver { $0.showToast(T(saved ? "streaming.unlock.saved" : "streaming.unlock.saveFailed")) } }
    view.onPointerInside = { [weak self] _ in self?.updateSystemKeys() }
    wireToolbar()
    wireRdp()
    wireRdpDragOut()
    wireDropTargets()
    watchNetwork()
    session.onFileUpdate = { [weak self] update in self?.fileUpdated(update) }
    session.onClipboardFailed = { [weak self] reason, message in self?.clipboardFailed(reason, message) }
    session.onPasteDropped = { [weak self] in self?.showToast(String(localized: "The clipboard did not reach the other computer in time, so nothing was pasted.")) }
  }

  @MainActor private func showVideo(_ unit: ViewerLinkVideo) {
    // In high-performance mode the RDP picture is shown; back from it, the stream resumes on a keyframe.
    guard rdp == nil else { return }
    if waitingForDesktop {
      guard unit.key else { return }
      waitingForDesktop = false
      setStatus(nil)
    }
    view.show(unit)
    // The new source's picture is up: the cover goes once the window has its shape.
    if view.covered, let size = uncoverAt, view.picture == size {
      uncoverAt = nil
      view.uncover(after: 0.3)
    }
    framesShown += 1
    framesThisSecond += 1
    unitsReceived += 1
    bytesThisSecond += unit.nalUnits.reduce(0) { $0 + $1.count }
    codecShown = unit.codec == .h264 ? "H.264" : "HEVC"
    if framesShown == 1 {
      setStatus(nil)
      // Back after a drop: the blurred last picture goes.
      if view.covered, uncoverAt == nil { view.uncover(after: 0.2) }
      reopen.connected()
      recordVisit(highPerformance: false)
      rdpIfWanted()
      // The first Mac this one ever shows: what is worth knowing, once. Most of it is about popping
      // windows out, which only a Windows 11 PC does too: the first PC gets a welcome of its own.
      if case .display = showing {
        if bar.windowsHost {
          if WelcomeSheet.take(.pc) { WelcomeSheet.show(over: window, name: window.title, kind: .pc, rdp: bar.rdpAvailable, windows: bar.sources.windows == true) }
        } else if bar.windowPicker != .hidden, WelcomeSheet.take(.mac) {
          WelcomeSheet.show(over: window, name: window.title)
        }
      }
    }
  }

  func send(_ json: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: json), let message = StreamProtocol.parseControl(data) else { return }
    link.send(message)
  }

  private func hello() {
    // As the Electron viewer: the screen's size, what the picture may at most fill.
    let screen = (window.screen ?? NSScreen.main)?.frame.size ?? NSSize(width: 1440, height: 900)
    let scale = window.backingScaleFactor
    var hello: [String: Any] = [
      "type": "hello", "protocol": 1, "viewerName": Host.current().localizedName ?? "Mac",
      "decoders": ["h264": true, "hevc": true], "windows": true, "android": true,
      "viewport": ["width": Int(screen.width * scale), "height": Int(screen.height * scale)],
    ]
    // Only a viewer that says so gets the rdp-udp track: the PC adds it by a new offer. Whether a
    // connection uses it is the sign-in sheet's choice (RdpUdpPreference).
    hello["rdpUdp"] = true
    send(hello)
    let quality = qualityStore.read()
    bar.quality = quality
    if keepsDock { send(["type": "show-dock", "enabled": true]) }
    if quality != StreamQuality() { send(["type": "quality"].merging(Self.json(quality)) { a, _ in a }) }
  }

  private func control(_ message: ControlMessage) {
    // About dropped files, the controls that come while RDP is up too (RemoteWindow+DropTarget).
    if takeDropAnswer(message) || takeDragOutAnswer(message) || takeFrameRateAnswer(message) { return }
    guard rdp == nil else { return }
    switch message {
    case let .sources(sources):
      bar.windowsHost = sources.platform == "win32"
      if let account = sources.rdpAccount { rdpAccount = account }
      rdpFrameRate.supported = sources.rdpFrameRate == true
      hostDragsOut = sources.dragOut == true
      updateHostDragOut()
      hostKeepsDock = sources.dock == true
      toolbar.show(sources: sources)
      bar.sources = .init(quality: sources.quality, scale: sources.scale, files: sources.files, windows: sources.windows)
      view.acceptsFiles = bar.takesFiles
      applyKeyMapping(platform: sources.platform)
      refreshToolbar()
      // Another app of this session (a proxy) said hello too: what is shown here stays.
      guard !selectedOnce else { return }
      selectedOnce = true
      send(["type": "select", "source": Self.json(first)])
    case let .selected(selected):
      statsGeneration += 1
      previousPlayback = nil
      encoder = nil
      bar.source = selected.source
      if selected.width > 0, selected.height > 0 {
        window.contentAspectRatio = NSSize(width: selected.width, height: selected.height)
        sourcePixels = CGSize(width: selected.width, height: selected.height)
      }
      toolbar.show(title: Self.title(of: selected.source, name: window.title))
      if selected.source != showing {
        outlineAsked = nil
        if !outline.isHidden { outline.dismiss() }
        if !view.covered { coverWhileSwitching() }
        view.deviceBody = nil
        view.releaseKeys()
      }
      if view.covered { uncoverAt = CGSize(width: selected.width, height: selected.height) }
      showing = selected.source
      // The desktop repeats a held key only when told; a Simulator or phone repeats it itself.
      view.forwardsRepeats = selected.source.kind != .simulator && selected.source.kind != .android
      switch selected.source {
      case .simulator, .android:
        view.touchMode = true
        // A phone scrolls with the wheel; a Simulator has none.
        view.touchWheel = selected.source.kind == .android
      default:
        view.touchMode = false
        view.deviceBody = nil
        bar.foldable = false
        bar.unfolded = false
        // The window takes the picture's shape at its own size, as the Electron viewer's does.
        fitToScreen()
      }
      if case let .simulator(udid) = selected.source, let body = bodies[udid] { view.deviceBody = body }
      showCursor()
      if bar.bodyShown, let body = view.deviceBody { showBody(body, picture: CGSize(width: selected.width, height: selected.height)) }
      toolbar.selectCurrent()
      refreshToolbar()
    case let .windows(list):
      if list.display != nil { listedDisplay = list.display }
      toolbar.show(windows: list.windows)
      if outlineAsked != nil { Self.log.info("outline: \(list.windows.count) windows, display \(list.display != nil)") }
      if let mode = outlineAsked, let display = list.display {
        outlineAsked = nil
        let mapper = InputMapper(picture: view.picture, view: view.bounds.size)
        outline.show(list.windows, display: display, picture: mapper.pictureRect, mode: mode,
                     at: outline.convert(window.mouseLocationOutsideOfEventStream, from: nil))
        if mode == .all {
          bar.layersShown = true
          refreshToolbar()
        }
      }
    case let .windowTitle(title): toolbar.show(title: title.window.title.isEmpty ? title.window.app : title.window.title)
    case let .consent(consent):
      bar.consentPending = consent.state == .pending || consent.state == .confirmCode
      refreshToolbar()
      if consent.state == .confirmCode { showCompareCode() }
      if consent.state == .pending {
        stage.show(.card(title: T("streaming.access.consent.title", ["name": window.title]), detail: T("streaming.access.consent.expires"),
                         steps: [T("streaming.access.consent.stepFind"), T("streaming.access.consent.stepAllow")], actions: []))
      }
      if consent.state == .denied {
        stage.show(.card(title: T("streaming.access.denied.title", ["name": window.title]), detail: T("streaming.access.denied.desc"),
                         steps: [], actions: [.init(title: T("streaming.access.denied.retry"), primary: true) { [weak self] in self?.openAgain() }]))
      }
      if consent.state == .granted, framesShown == 0 { setStatus(T("streaming.status.waitingPicture")) }
    case let .screenLock(lock): if lock.locked { screenLocked() } else { screenUnlocked() }
    case let .unlockResult(result): perform(unlockFlow.result(result.outcome))
    case let .error(error): showError(error)
    case let .deviceBody(message):
      bodies[message.udid] = message.body
      guard case let .simulator(udid) = showing, udid == message.udid, bar.bodyShown else { return }
      view.deviceBody = message.body
      showBody(message.body, picture: view.picture)
    case let .bootProgress(progress):
      switch progress.state {
      case .booting: setStatus(T("streaming.status.booting", ["name": "Simulator"]))
      case .booted: setStatus(nil)
      case .failed: setStatus(T("streaming.error.boot_failed"))
      }
    case let .cursor(cursor):
      lastCursor = cursor
      showCursor()
    case let .audio(audio):
      bar.sound = audio.enabled
      session.setSound(audio.enabled)
      refreshToolbar()
    case let .encoder(report): encoder = report
    default: break
    }
  }

  /// The other Mac's cursor at the picture's current size; a Simulator or phone keeps the arrow.
  private func showCursor() {
    guard !view.touchMode, let cursor = lastCursor else { view.remoteCursor = nil; return }
    view.remoteCursor = cursors.cursor(for: cursor)
  }


  /// The window takes the device's shape (open or closed), the fold button its state.
  func showBody(_ body: DeviceBody, picture: CGSize) {
    let unfolded = DeviceFrameLayout.unfolded(body, picture: picture)
    let size = unfolded ? CGSize(width: body.fold!.width, height: body.fold!.height) : CGSize(width: body.width, height: body.height)
    let aspect = NSSize(width: size.width + 30, height: size.height + 30)
    // The window takes the device's shape now, at the height it has, as wide as its title bar needs.
    let content = window.contentRect(forFrameRect: window.frame)
    let narrowest = toolbar.minimumWidth
    let fitted = Self.fitted(content.size, aspect: aspect, narrowest: narrowest)
    if fitted.width > narrowest {
      window.contentAspectRatio = aspect
    } else {
      window.contentResizeIncrements = NSSize(width: 1, height: 1)  // no fixed shape: the body sits in the middle
    }
    // From where the window is, about its centre, as fitToScreen does.
    let target = window.frameRect(forContentRect: NSRect(origin: .zero, size: fitted))
    let current = window.frame
    var frame = NSRect(x: (current.midX - target.width / 2).rounded(), y: (current.midY - target.height / 2).rounded(),
                       width: target.width, height: target.height)
    if let screen = (window.screen ?? NSScreen.main)?.visibleFrame {
      frame.origin.x = min(max(frame.minX, screen.minX), screen.maxX - frame.width)
      frame.origin.y = min(max(frame.minY, screen.minY), screen.maxY - frame.height)
    }
    resize(to: frame)
    bar.foldable = body.fold != nil
    bar.unfolded = unfolded
    refreshToolbar()
  }

  #if LOBEHUB_TEST_HOOKS
  /// A left click at this point of the screen (Cocoa coordinates), through AppKit as a real one goes:
  /// for end-to-end runs that must not move the pointer of the Mac they run on.
  public func click(atScreen point: NSPoint) {
    let inWindow = window.convertPoint(fromScreen: point)
    for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
      guard let event = NSEvent.mouseEvent(with: type, location: inWindow, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                           windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)
      else { continue }
      window.sendEvent(event)
    }
  }
  #endif

  /// A content size of `aspect`'s shape and `current`'s height, never narrower than `narrowest`
  /// (what the title bar needs).
  static func fitted(_ current: NSSize, aspect: NSSize, narrowest: CGFloat) -> NSSize {
    guard aspect.height > 0 else { return current }
    return NSSize(width: max(narrowest, (current.height * aspect.width / aspect.height).rounded()), height: current.height)
  }

  /// Shows this source now (LobeHub asked for one of the other Mac's Simulators).
  public func select(_ source: StreamSource) {
    guard !isClosed else { return }
    window.makeKeyAndOrderFront(nil)
    guard selectedOnce else {
      first = source
      return
    }
    send(["type": "select", "source": Self.json(source)])
  }

  private func fileUpdated(_ update: FileTransferUpdate) {
    switch update {
    case let .sending(_, sent, size) where size > 0: showToast(String(localized: "Sending… \(Int(Double(sent) / Double(size) * 100))%"), hideAfter: nil)
    case let .done(_, savedAs, placedIn):
      if let placedIn, !placedIn.isEmpty { showToast(String(localized: "Dropped \(savedAs) into \(placedIn).")) }
      else { showToast(String(localized: "Saved \(savedAs) to Downloads.")) }
    case let .failed(_, reason, message): showToast(Self.describeFile(reason, message))
    default: break
    }
  }

  private func clipboardFailed(_ reason: ClipboardSyncFailure, _ message: String?) {
    switch reason {
    case .tooLarge: showToast(String(localized: "What was copied is over 10 MB, so it stayed where it was copied."))
    case .outdated: showToast(String(localized: "The other computer runs an older LobeHub: copying there does not reach this Mac."))
    case .failed: showToast(message ?? String(localized: "The clipboard could not be shared."))
    }
  }

  private func stateChanged(_ next: String, _ reason: String?) {
    state = next
    updateSystemKeys()
    bar.connection = switch next {
    case "connected": .connected
    case "ended": reopen.isReopening ? .reconnecting : .ended
    default: .connecting
    }
    refreshToolbar()
    switch next {
    case "connecting": if framesShown == 0 { setStatus(T("streaming.status.connecting", ["name": window.title])) }
    case "ended":
      statsLabel.stringValue = ""
      network = nil
      encoder = nil
      previousPlayback = nil
      statsGeneration += 1
      endRdp()
      bar.rdpAvailable = false
      rdpUdpOpen = false
      refreshToolbar()
      if reopen.shouldReopen(after: reason) {
        // The other Mac's helper made way for a new one, a PC asks its user to turn remote control
        // on, or the picture dropped (sleep, a lost network): open again and show what was shown,
        // over the last picture blurred.
        if framesShown > 0 { _ = view.coverWithLastPicture() }
        bar.connection = .reconnecting
        refreshToolbar()
        framesShown = 0
        selectedOnce = false
        first = showing
        scheduleReopen(after: reopen.delay(after: reason), asking: reason == "remote_control_asking")
        return
      }
      if view.covered { view.uncover() }
      showEnded(reason)
      session.close()
      onEnded?(reason)
    default: break
    }
  }

  func setStatus(_ text: String?) { stage.show(text.map { .progress($0) }) }

  /// Opens again after `delay`, or once this Mac is on a network again; waking opens at once.
  private func scheduleReopen(after delay: TimeInterval, asking: Bool) {
    pendingReopen?.cancel()
    guard networkWatch.online else {
      setStatus(T("streaming.status.waitingNetwork"))
      pendingReopen = nil
      waitingForNetwork = true
      return
    }
    setStatus(asking ? T("streaming.status.remoteControlAsking", ["name": window.title]) : T("streaming.status.reconnecting"))
    let work = DispatchWorkItem { [weak self] in
      guard let self, !self.isClosed else { return }
      self.pendingReopen = nil
      self.link.open(deviceId: self.deviceId, relayOnly: self.relayOnly)
    }
    pendingReopen = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  /// Woke, or on a network again: a wait for the next try ends now.
  func networkMayBeBack() {
    guard !isClosed else { return }
    if waitingForNetwork {
      waitingForNetwork = false
      // The helper's gateway socket comes back first.
      scheduleReopen(after: 1, asking: false)
    } else if let pending = pendingReopen {
      pending.cancel()
      scheduleReopen(after: 0.5, asking: false)
    }
  }

  /// Opens the session again (Send request again, Try again), to show what was shown; `retrust`:
  /// trusting the Mac's changed identity key once both screens showed the same digits.
  public func openAgain(retrust: Bool = false) {
    pendingReopen?.cancel()
    pendingReopen = nil
    waitingForNetwork = false
    framesShown = 0
    selectedOnce = false
    first = showing
    setStatus(T("streaming.status.connecting", ["name": window.title]))
    peerIdentity = nil
    link.open(deviceId: deviceId, relayOnly: relayOnly, retrust: retrust)
  }

  private var toastGeneration = 0
  func showToast(_ text: String, hideAfter seconds: Double? = 4) {
    toast.show(text)
    toastGeneration += 1
    guard let seconds else { return }
    let generation = toastGeneration
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
      if self?.toastGeneration == generation { self?.toast.show(nil) }
    }
  }

  /// Blurs the last picture over the stream until the new source shows (at most a few seconds).
  func coverWhileSwitching() {
    guard view.coverWithLastPicture() else { return }
    uncoverAt = nil
    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
      guard let self, self.view.covered else { return }
      self.uncoverAt = nil
      self.view.uncover()
    }
  }

  public func windowDidBecomeKey(_ notification: Notification) {
    view.pointerInside = view.bounds.contains(view.convert(window.mouseLocationOutsideOfEventStream, from: nil))
    // What is copied crosses over only when sync is on for this Mac (the Electron viewer's choice).
    session.setInStream(rdp == nil && clipboardSyncOn)
    sendCopiedText()
    updateSystemKeys()
  }

  public func windowDidResignKey(_ notification: Notification) {
    updateSystemKeys()
    view.releaseKeys()
    session.setInStream(false)
  }

  /// System shortcuts (⌘Tab, ⌘Space, screenshots) go to the other Mac while this window is in front,
  /// its stream is up and the pointer is over the picture; otherwise they stay with this Mac. The
  /// helper takes them from macOS.
  /// In full screen the Dock's swipes go there too: the other Mac's spaces, not this one's.
  func updateSystemKeys() {
    let want = !isClosed && state == "connected" && window.isKeyWindow && view.pointerInside
    let gestures = want && inFullScreen && !bar.windowsHost && rdp == nil
    guard want != keysWanted || gestures != gesturesWanted else { return }
    keysWanted = want
    gesturesWanted = gestures
    link.wantSystemKeys(want, gestures: gestures)
    if !want { showKeysNotice(false) }
  }

  private func systemKeysAnswered(_ taken: Bool, _ missing: String?) {
    keysMissing = taken ? nil : (missing ?? "accessibility")
    showKeysNotice(!taken && keysWanted && !keysNoticeDismissed)
  }

  private func showKeysNotice(_ show: Bool) {
    guard show else { keysNotice?.removeFromSuperview(); keysNotice = nil; return }
    guard keysNotice == nil else { return }
    let notice = SystemKeysNotice(name: window.title)
    notice.onAllow = { [weak self] in
      // The helper keeps trying: once allowed, the keys arrive and this goes away by itself.
      guard let self, let missing = self.keysMissing else { return }
      self.link.allowSystemKeys(missing)
    }
    notice.onDismiss = { [weak self] in
      self?.keysNoticeDismissed = true
      self?.showKeysNotice(false)
    }
    view.addSubview(notice)
    NSLayoutConstraint.activate([
      notice.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      notice.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -12),
    ])
    keysNotice = notice
  }

  public func windowWillClose(_ notification: Notification) {
    guard !isClosed else { return }
    isClosed = true
    pendingReopen?.cancel()
    networkWatch.stop()
    topBandWatch?.invalidate()
    keepLastPicture()
    endRdp()
    updateSystemKeys()
    if let keyUpMonitor { NSEvent.removeMonitor(keyUpMonitor) }
    statsTimer?.invalidate()
    networkTimer?.invalidate()
    hintPopover?.close()
    session.close()
    link.close()
  }
}
