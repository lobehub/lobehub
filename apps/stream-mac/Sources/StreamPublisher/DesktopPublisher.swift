import Foundation
import MacMediaFacade
import StreamProtocol

public struct ConsentAnswer: Equatable, Sendable {
  public var granted: Bool
  /// A credential to hand the viewer: its user allowed it from now on.
  public var credential: String?
  public init(granted: Bool, credential: String? = nil) { self.granted = granted; self.credential = credential }
}

/// One consent question, for a host that checks identities (the helper).
public struct ConsentRequest: Sendable {
  public var viewerName: String
  public var credential: String?
  /// The viewer trusts this Mac's changed key again: the person here is asked with the six digits.
  public var confirmCode: Bool
  /// The person here compares the six digits: the viewer shows its own.
  public var showCode: @Sendable () -> Void
}

/// What is streamed, for the streaming indicator on this Mac.
public struct PublishingSource: Equatable, Sendable {
  public var kind: String
  public var name: String?
}

public struct DesktopPublisherOptions: Sendable {
  /// Whether this viewer may see the desktop, presenting its unattended credential.
  public var requestConsent: @Sendable (_ viewerName: String, _ credential: String?) async -> ConsentAnswer
  /// Asks in place of `requestConsent` when set, with what the viewer's hello says about the digits.
  public var requestConsentWith: (@Sendable (ConsentRequest) async -> ConsentAnswer)?
  /// Whether this viewer may see this Mac's Simulators, asked apart from the desktop once per session
  /// (a viewer allowed the desktop sees them anyway). Nil: no one is asked.
  /// `showCode`: the person here compares the six digits, so the viewer shows its own.
  public var requestSimulatorConsent: (@Sendable (_ viewerName: String, _ showCode: @escaping @Sendable () -> Void) async -> Bool)?
  /// Whether this viewer, which only pairs, is allowed from now on: asked with the six digits
  /// (`showCode`), it gets the credential the answer carries. Nil: a pairing is refused.
  public var requestPairConsent: (@Sendable (_ viewerName: String, _ showCode: @escaping @Sendable () -> Void) async -> ConsentAnswer)?
  /// The input a source drives; nil leaves it view-only. `globalPoints` for a window's input.
  public var openInput: @Sendable (_ globalPoints: Bool) -> PointerKeyboard?
  /// The plan's relay bitrate, applied while the session goes through the relay.
  public var relayBitrateMbps: Double?
  public var onPublishing: (@Sendable (_ viewerName: String, _ source: PublishingSource?) -> Void)?
  /// Guides whoever sits at this Mac to a permission streaming lacks ("screen", "accessibility").
  public var onPermissionNeeded: (@Sendable (_ permission: String) -> Void)?
  /// The clipboard of the desktop: the Mac's own, or a private one in tests.
  public var pasteboard: MacPasteboard = MacPasteboard()
  /// Where received files are saved.
  public var downloads = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Downloads")
  /// Drops saved files at a global point, as dragging them there would; nil keeps them in Downloads.
  public var place: (@Sendable (_ files: [URL], _ point: CGPoint) async -> DropOutcome)?
  public var reveal: @Sendable (URL) -> Void = { file in NSWorkspaceReveal(file) }
  /// Shows this Mac's Dock although it hides by itself, or puts that back; nil where it cannot.
  public var showDock: (@Sendable (Bool) -> Void)?
  /// The plan's file limit while the session goes through the relay.
  public var relayFileBytes: Int?
  /// The titles of the windows streamed on their own, whenever they change (the menu bar lists them).
  public var onWindows: (@Sendable (_ titles: [String]) -> Void)?
  /// Brings a window in front for the viewer; a recorder in tests.
  public var focusWindow: @Sendable (UInt32) -> Void = { _ = LHWindows.focusWindow($0) }

  public init(requestConsent: @escaping @Sendable (String, String?) async -> ConsentAnswer,
              openInput: @escaping @Sendable (Bool) -> PointerKeyboard? = { global in
                SystemInput.hasAccessibilityAccess ? SystemInput(globalPoints: global) : nil
              },
              relayBitrateMbps: Double? = nil,
              onPublishing: (@Sendable (String, PublishingSource?) -> Void)? = nil,
              onPermissionNeeded: (@Sendable (String) -> Void)? = nil) {
    self.requestConsent = requestConsent; self.openInput = openInput; self.relayBitrateMbps = relayBitrateMbps
    self.onPublishing = onPublishing; self.onPermissionNeeded = onPermissionNeeded
  }
}

/// The publishing end's application logic for the desktop and its windows, as
/// host/publisherController.ts does it: answers hello with the sources, asks the person at the Mac
/// once per session, opens the selected capture with the viewer's limits, feeds receiver reports into
/// rate control and keyframe requests into the encoder, and applies input to what is streamed. The
/// current source keeps streaming until a new one is allowed, so a refusal leaves the viewer where
/// it was. Control runs on one serial queue; frames go straight from the capture queue.
public final class DesktopPublisher: @unchecked Sendable {
  struct Active {
    var source: StreamSource
    var capture: VideoSource
    var input: PointerKeyboard?
    var watcher: DispatchSourceTimer?
    /// A Simulator's or phone's own input, clipboard and sound.
    var device: DeviceInput?
    var clipboard: ClipboardBackend?
    var tap: LHAudioTap?
  }

  private static let encoderReportMs = 1000.0
  private static let watchIntervalMs = 1000

  let session: PublisherSession
  let options: DesktopPublisherOptions
  let queue = DispatchQueue(label: "lobehub.stream.publisher")

  // Only on `queue`.
  var hello: ControlMessage.Hello?
  private var quality = StreamQuality()
  var desktopAllowed = false
  var simulatorsAllowed = false
  /// Consent questions still open; closing cancels them, which closes their dialogs.
  var consentAsks: [Task<Void, Never>] = []
  var generation = 0
  var active: Active?
  /// The names of Simulators selected, for the streaming indicator.
  var simulatorNames: [String: String] = [:]
  var phoneNames: [String: String] = [:]
  /// adb's phone list, polled while a viewer that streams phones is here.
  var phoneWatch: DispatchSourceTimer?
  /// Proxy apps' menu bars, kept current once asked for.
  private var menuWatch: MenuWatch?
  var sentPhones: [AndroidEntry]?
  var aimd = AimdController(Bitrate.profile(.display, link: nil))
  var link: StreamLink?
  /// The ceiling the usual pacing is taken from, the rate last given to the pacer, and the
  /// viewer's keyframe requests held back while an IDR still leaves it.
  private var pacingCeiling = 0
  private var pacing: Double?
  private let keyframes = KeyframeGate()
  private var lastEncoderReportMs = -Double.infinity
  var closed = false
  /// The viewer's sound switch, once it has used it; until then the desktop has sound.
  private var audioChoice: Bool?
  private let audioGate = AudioGate()
  private lazy var cursor = CursorWatch(queue: queue) { [weak self] message in self?.session.sendControl(message) }
  private lazy var screenLock: ScreenLockGuard = {
    let guardian = ScreenLockGuard(queue: queue) { [weak self] message in self?.session.sendControl(message) }
    guardian.onUnlocked = { [weak self] in self?.resumeAfterLock() }
    return guardian
  }()
  /// The viewer's switch for the Dock, and what the option was last told.
  private var dockWanted = false
  private var dockShown = false
  /// The display whose capture the lock stopped, opened again at unlock.
  private var stoppedByLock: StreamSource?
  /// What the clipboard and files queues may know of the control queue's state.
  private let access = Access()
  private let clipboardQueue = DispatchQueue(label: "lobehub.stream.clipboard")
  private var clipboard: ClipboardServer!
  private var files: FileReceiver!
  private var dragOut: DragOutSender!
  /// Windows streamed beside the selected source, for a viewer that said `windows: true`.
  private var windowStreams: WindowStreams!
  /// Input for windows streamed on their own, when no window or desktop is selected.
  private var windowInput: PointerKeyboard?
  private var raisedWindow: UInt32?

  public init(session: PublisherSession, options: DesktopPublisherOptions) {
    self.session = session
    self.options = options
    session.onControl = { [weak self] message in self?.queue.async { self?.onControl(message) } }
    session.onInput = { [weak self] message in self?.queue.async { self?.applyInput(message) } }
    session.onStats = { [weak self] report in self?.queue.async { self?.onStats(report) } }
    session.onKeyframeRequest = { [weak self] in
      self?.queue.async {
        guard let self, self.keyframes.admits(nowMs: DispatchTime.now().uptimeNanoseconds.ms) else { return }
        self.active?.capture.requestKeyframe()
      }
    }
    windowStreams = WindowStreams(session: session, queue: queue)
    windowStreams.onMainShare = { [weak self] bitrate in self?.active?.capture.setBitrate(bitrate) }
    windowStreams.onWindowsChanged = { [weak self] titles in
      guard let self else { return }
      self.access.streamedWindows = self.windowStreams.streamedIds
      self.options.onWindows?(titles)
    }
    session.onStreamKeyframeRequest = { [weak self] ssrc in self?.queue.async { self?.windowStreams.requestKeyframe(ssrc: ssrc) } }

    let access = access
    let send: (ClipboardWire) -> Void = { [session] wire in session.sendClipboard(wire.data, binary: wire.binary) }
    clipboard = ClipboardServer(
      backend: { [pasteboard = options.pasteboard] in access.clipboard(mac: pasteboard) },
      send: send,
      sync: PublisherClipboardSync(queue: clipboardQueue, allowed: { access.syncsMacClipboard },
                                   pasteboard: options.pasteboard, send: send))
    var placer: (@Sendable ([URL], (x: Double, y: Double), Int?) async -> DropOutcome)?
    if let place = options.place {
      placer = { (files: [URL], point: (x: Double, y: Double), windowId: Int?) async -> DropOutcome in
        // Dropping moves this Mac's pointer: only for a viewer allowed to control its desktop.
        guard access.desktopAllowed, let frame = Self.dropFrame(windowId: windowId, access: access) else { return DropOutcome(dropped: false) }
        let global = InputBridge.windowPoint(frame, point.x, point.y)
        return await place(files, CGPoint(x: global.x, y: global.y))
      }
    }
    let relayFileBytes = options.relayFileBytes
    files = FileReceiver(
      directory: options.downloads,
      allowed: { access.desktopAllowed && (access.streamingDesktop || !access.streamedWindows.isEmpty) },
      maxBytes: { access.link == .relay ? relayFileBytes : nil },
      place: placer,
      reveal: options.reveal,
      send: { [session] data in session.sendFiles(data) })
    session.onClipboard = { [weak self] data, binary in
      self?.clipboardQueue.async { self?.clipboard.onMessage(data, binary: binary) }
    }
    dragOut = DragOutSender(queue: DispatchQueue(label: "lobehub.stream.drag-out"),
                            allowed: { access.desktopAllowed && (access.streamingDesktop || !access.streamedWindows.isEmpty) },
                            send: { [session] data, binary in session.sendFiles(data, binary: binary) })
    session.onFiles = { [weak self] data, binary in
      if !binary, DragOutMessage.isDragOut(data) { self?.dragOut.onMessage(data) } else { self?.files.onMessage(data, binary: binary) }
    }
  }

  /// The person at this Mac took the streamed windows back (menu bar): they return where they were
  /// and stop streaming; the viewer closes them.
  public func takeBackWindows() {
    queue.async { self.windowStreams.closeAll(notify: true) }
  }

  public func close() {
    queue.sync {
      closed = true
      for ask in consentAsks { ask.cancel() }
      consentAsks = []
      generation += 1
      closeActive()
      updateDock()
    phoneWatch?.cancel()
      menuWatch?.stop()
      windowStreams.closeAll()
      windowInput?.close()
      windowInput = nil
      screenLock.close()
    }
    clipboardQueue.sync { clipboard.close() }
    files.close()
    dragOut.close()
  }

  // MARK: - Control

  private func onControl(_ message: ControlMessage) {
    guard !closed else { return }
    // A viewer that only pairs gets its answer and nothing else: no sources, no capture, no input.
    guard hello?.purpose != "pair" else { return }
    switch message {
    case let .hello(next) where next.purpose == "pair":
      hello = next
      pair()
    case let .hello(next):
      hello = next
      options.onPublishing?(next.viewerName, nil)
      sendSources()
    case let .select(selection): select(selection.source)
    case .listWindows: sendWindows()
    case let .hinge(hinge): active?.device?.hinge(hinge.angle)
    case let .showDock(choice):
      dockWanted = choice.enabled
      updateDock()
    case let .quality(next): setQuality(next)
    case let .audio(choice):
      audioChoice = choice.enabled
      applyAudio()
    case let .unlock(request): unlockScreen(request.password)
    case let .dropHover(point): session.sendControl(.dropTarget(dropTarget(x: point.x, y: point.y)))
    case let .openWindow(ref): openWindow(UInt32(ref.windowId), alpha: ref.alpha == true)
    case let .closeWindow(ref): windowStreams.close(UInt32(ref.windowId), notify: false)
    case let .focusWindow(ref):
      guard desktopAllowed, windowStreams.frame(of: UInt32(ref.windowId)) != nil else { return }
      options.focusWindow(UInt32(ref.windowId))
      windowStreams.focus(UInt32(ref.windowId))
    case let .resizeWindow(request):
      guard desktopAllowed, windowStreams.frame(of: UInt32(request.windowId)) != nil else { return }
      _ = WindowControl.resize(request)
    case let .windowAction(request):
      guard desktopAllowed, windowStreams.frame(of: UInt32(request.windowId)) != nil else { return }
      _ = WindowControl.perform(request)
    case let .quitApp(app):
      guard desktopAllowed else { return }
      WindowControl.quit(bundleId: app.bundleId)
    case let .appIcon(app):
      guard desktopAllowed, let png = WindowControl.icon(bundleId: app.bundleId) else { return }
      session.sendControl(.appIconData(.init(bundleId: app.bundleId, png: png)))
    case let .appMenu(app):
      guard desktopAllowed else { return }
      if menuWatch == nil {
        menuWatch = MenuWatch(queue: queue) { [weak self] menus in
          guard let self, !self.closed else { return }
          self.session.sendControl(.appMenuData(menus))
        }
      }
      menuWatch?.ask(app.bundleId)
    case let .menuAction(action):
      guard desktopAllowed else { return }
      DispatchQueue.global(qos: .userInitiated).async {
        _ = AppMenus.press(bundleId: action.bundleId, path: action.path, title: action.title)
      }
    case let .launchApp(app):
      guard hello?.windows == true else { return }
      withConsent { [self] in resolveLaunch(app.bundleId) }
    default: break
    }
  }

  /// The viewer only pairs: the person here compares the digits and allows it from now on. It gets
  /// the answer and its credential; the viewer then closes the session.
  private func pair() {
    session.sendControl(.consent(.init(state: .pending)))
    let viewerName = hello?.viewerName ?? ""
    let ask = options.requestPairConsent
    let showCode: @Sendable () -> Void = { [weak self] in
      self?.queue.async {
        guard let self, !self.closed else { return }
        self.session.sendControl(.consent(.init(state: .confirmCode)))
      }
    }
    consentAsks.append(Task {
      let answer = await ask?(viewerName, showCode) ?? ConsentAnswer(granted: false)
      self.queue.async {
        guard !self.closed else { return }
        self.session.sendControl(.consent(.init(state: answer.granted ? .granted : .denied)))
        if let issued = answer.credential { self.session.sendControl(.unattendedCredential(.init(credential: issued))) }
      }
    })
  }

  /// Streams one more window on its own SSRC, after the same consent as selecting a source.
  private func openWindow(_ windowId: UInt32, alpha: Bool) {
    guard hello?.windows == true else { return }
    withConsent { [self] in
      defer {
        if windowStreams.frame(of: windowId) == nil {
          windowStreams.close(windowId, notify: false)
          session.sendControl(.windowClosed(.init(windowId: Int(windowId))))
        }
      }
      guard ScreenCapture.hasScreenRecordingAccess || LHDisplay.requestScreenRecordingAccess() else {
        options.onPermissionNeeded?("screen")
        sendError("screen_recording_denied", "LobeHub is not allowed to record the screen of the streamed Mac. Allow it under Privacy & Security → Screen Recording there.")
        return
      }
      link = session.link
      let viewport = CaptureSize.viewport(link: link, viewport: hello?.viewport.map { .init(width: $0.width, height: $0.height) },
                                          scale: quality.scale)
      do {
        if windowStreams.isEmpty && active == nil { windowStreams.setTotal(aimd.current) }
        try windowStreams.open(windowId, options: .init(alpha: alpha, codec: hello?.decoders.hevc == true ? .h265 : .h264,
                                                        scale: quality.scale, viewport: viewport))
        if windowInput == nil { windowInput = options.openInput(true) }
        // Its windows' viewers hear when the Mac locks, as the desktop's does.
        screenLock.watch()
        // And they show this Mac's cursor shapes, whatever the main window shows.
        cursor.watch(sourceWidth: ScreenCapture.mainDisplayFrame.width)
      } catch where alpha {
        // A transient popup can disappear before capture starts. Only its
        // subscribers need the scoped window-closed, not a session-wide error.
        return
      } catch WindowStreams.Failure.tooMany {
        sendError("too_many_windows", "Close a window from this Mac first: \(WindowStreams.slots) stream at once.")
      } catch {
        sendError("source_unavailable", "The window is no longer open on the streamed Mac.")
      }
    }
  }

  private func select(_ source: StreamSource) {
    stoppedByLock = nil
    generation += 1
    let current = generation
    if case let .simulator(udid) = source {
      withSimulatorConsent(generation: current) { [self] in selectSimulator(udid, generation: current) }
      return
    }
    if case let .android(serial) = source {
      // A phone plugged into this Mac is the person's own: they allow it like the desktop.
      withConsent(generation: current) { [self] in selectAndroid(serial, generation: current) }
      return
    }
    guard source.kind == .display || source.kind == .window else {
      sendError("source_unavailable", "This Mac streams its desktop, its windows and its Simulators here; choose one of those.")
      return
    }
    withConsent(generation: current) { [self] in openSelected(source) }
  }

  /// Runs `then` once the person at this Mac allowed the viewer (asking them the first time); a newer
  /// selection made meanwhile (`generation`) cancels it.
  private func withConsent(generation current: Int? = nil, then: @escaping @Sendable () -> Void) {
    if desktopAllowed {
      then()
      return
    }
    session.sendControl(.consent(.init(state: .pending)))
    let viewerName = hello?.viewerName ?? ""
    let credential = hello?.unattendedCredential
    let confirmCode = hello?.confirmCode ?? false
    let ask = options.requestConsent, askWith = options.requestConsentWith
    let showCode: @Sendable () -> Void = { [weak self] in
      self?.queue.async {
        guard let self, !self.closed else { return }
        self.session.sendControl(.consent(.init(state: .confirmCode)))
      }
    }
    consentAsks.append(Task {
      let answer = if let askWith {
        await askWith(ConsentRequest(viewerName: viewerName, credential: credential, confirmCode: confirmCode, showCode: showCode))
      } else {
        await ask(viewerName, credential)
      }
      self.queue.async {
        guard !self.closed else { return }
        self.session.sendControl(.consent(.init(state: answer.granted ? .granted : .denied)))
        if let issued = answer.credential { self.session.sendControl(.unattendedCredential(.init(credential: issued))) }
        self.desktopAllowed = answer.granted
        self.access.update(desktopAllowed: answer.granted, active: self.active.map { ($0.source, $0.input != nil) }, link: self.link)
        // A newer selection superseded this one while the person at the Mac decided.
        guard current.map({ $0 == self.generation }) ?? true else { return }
        if answer.granted {
          then()
        } else {
          self.sendError("consent_denied", "The person at the streamed Mac did not allow this.")
        }
      }
    })
  }

  private func openSelected(_ source: StreamSource) {
    let current = generation
    let screenLock = screenLock
    // A sleeping display lists nothing to capture: wake it first, off the control queue.
    Task {
      await screenLock.wakeForCapture()
      self.queue.async {
        guard !self.closed, current == self.generation else { return }
        self.openNow(source)
      }
    }
  }

  func openNow(_ source: StreamSource) {
    closeActive()
    defer { updateDock() }
    do {
      activate(try open(source))
    } catch let failure as SourceFailure {
      sendError(failure.code, failure.message)
    } catch {
      sendError("source_unavailable", "\(error)")
    }
  }

  /// Where a drop's point is: in a window streamed on its own (where it really is, the virtual display
  /// included), else in what is selected, controlled by the viewer.
  static func dropFrame(windowId: Int?, access: Access,
                        frameOf: (UInt32) -> CGRect? = { id in var f = CGRect.zero; return LHWindows.frameOfWindow(id, frame: &f, title: nil) ? f : nil }) -> CGRect? {
    if let windowId {
      guard access.streamedWindows.contains(UInt32(windowId)) else { return nil }
      return frameOf(UInt32(windowId))
    }
    return access.canControl ? access.frame() : nil
  }

  /// Makes an opened source the current one: input, clipboard, cursor and sound follow it.
  func activate(_ next: Active) {
    closeActive()
    active = next
    access.update(desktopAllowed: desktopAllowed, active: (next.source, next.input != nil), link: link)
    access.deviceClipboard = next.clipboard
    announce(next.source)
    activateExtras(next.source)
    updateDock()
  }

  /// Only for a viewer that controls the whole desktop: one window, a Simulator or a phone has no
  /// Dock to reach. Between two sources (closeActive) it stays as it is, so it does not slide twice.
  private func updateDock() {
    let show = dockWanted && !closed && desktopAllowed && active?.source.kind == .display && active?.input != nil
    guard show != dockShown else { return }
    dockShown = show
    options.showDock?(show)
  }

  private struct SourceFailure: Error { var code: String; var message: String }

  /// The codec the session sends: a source that fails to start puts back the one before it.
  var codecInUse: VideoCodec?

  func useCodec(_ codec: VideoCodec) {
    codecInUse = codec
    session.useCodec(codec)
  }

  private func open(_ source: StreamSource) throws -> Active {
    if case let .simulator(udid) = source { return try openSimulator(udid) }
    guard ScreenCapture.hasScreenRecordingAccess || LHDisplay.requestScreenRecordingAccess() else {
      options.onPermissionNeeded?("screen")
      throw SourceFailure(code: "screen_recording_denied", message: "LobeHub is not allowed to record the screen of the streamed Mac. Allow it under Privacy & Security → Screen Recording there.")
    }
    let codec: VideoCodec = hello?.decoders.hevc == true ? .h265 : .h264
    useCodec(codec)
    link = session.link
    aimd = AimdController(bitrateLimits())
    let viewport = CaptureSize.viewport(link: link, viewport: hello?.viewport.map { .init(width: $0.width, height: $0.height) },
                                        scale: quality.scale)
    let displayFrame = ScreenCapture.mainDisplayFrame
    let displayPixels = ScreenCapture.mainDisplayPixels

    let target: ScreenCapture.Target
    let size: CaptureSize.Size
    var windowFrame = CGRect.zero
    switch source {
    case let .window(windowId):
      var frame = CGRect.zero
      guard LHWindows.frameOfWindow(UInt32(windowId), frame: &frame, title: nil) else {
        throw SourceFailure(code: "source_unavailable", message: "The window is no longer open on the streamed Mac.")
      }
      windowFrame = frame
      target = .window(UInt32(windowId))
      size = CaptureSize.fitWindow(frame: frame, displayPixelWidth: Int(displayPixels.width), displayWidth: displayFrame.width,
                                   scale: quality.scale, viewport: viewport, maxShortSide: quality.maxShortSide)
    default:
      target = .display
      let pixels = quality.scale == 1 ? displayFrame.size : displayPixels
      size = CaptureSize.fitDisplay(pixelWidth: Int(pixels.width), pixelHeight: Int(pixels.height), viewport: viewport,
                                    maxShortSide: quality.maxShortSide)
    }

    let selected = SelectedOnce(session: session, codec: codec, source: source)
    let capture = try ScreenCapture(
      target: target, width: size.width, height: size.height, codec: codec, bitrate: aimd.current,
      onFrame: { [session, keyframes] frame in
        selected.announce(width: frame.width, height: frame.height)
        if frame.key { keyframes.sent(keyframeBytes: frame.data.count, nowMs: DispatchTime.now().uptimeNanoseconds.ms) }
        session.sendVideo(frame.data, codec: codec, paramSets: frame.key ? frame.paramSets : [], captureUs: frame.captureUs)
      },
      onStopped: { [weak self] message in self?.queue.async { self?.captureStopped(source, message) } },
      onAudio: { [session, audioGate] packet, captureUs in
        // Captured with the picture and only gated here, so the switch takes effect at once.
        if audioGate.enabled { session.sendAudio(packet, captureUs: captureUs) }
      })

    var input: PointerKeyboard?
    var watcher: DispatchSourceTimer?
    if case let .window(windowId) = source {
      options.focusWindow(UInt32(windowId))
      watcher = watch(windowId: UInt32(windowId), frame: windowFrame)
    }
    input = options.openInput(source.kind == .window)
    if input == nil {
      _ = SystemInput.requestAccessibilityAccess()
      options.onPermissionNeeded?("accessibility")
      sendError("input_unavailable", "View only: LobeHub is not allowed to control the streamed Mac. Allow it in System Settings there; a guide is open on it.")
    }
    return Active(source: source, capture: capture, input: input, watcher: watcher)
  }

  /// A window is sampled once a second: a new size reopens its capture, a new title is told.
  private func watch(windowId: UInt32, frame: CGRect) -> DispatchSourceTimer {
    let timer = DispatchSource.makeTimerSource(queue: queue)
    var captured = frame
    var title: String?
    timer.schedule(deadline: .now() + .milliseconds(Self.watchIntervalMs), repeating: .milliseconds(Self.watchIntervalMs))
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      var next = CGRect.zero
      var nextTitle: NSString?
      guard LHWindows.frameOfWindow(windowId, frame: &next, title: &nextTitle) else { return }
      if let nextTitle = nextTitle as String?, nextTitle != title {
        title = nextTitle
        let app = (try? LHWindows.list()).flatMap { $0.first { $0.windowId == windowId }?.app } ?? ""
        self.session.sendControl(.windowTitle(.init(window: Self.entry(app: app, id: Int(windowId), title: nextTitle))))
      }
      if CaptureSize.windowResized(captured, next) {
        captured = next
        self.select(.window(windowId: Int(windowId)))
      }
    }
    timer.resume()
    return timer
  }

  func captureStopped(_ source: StreamSource, _ message: String) {
    guard active?.source == source else { return }
    // A closed window hands the viewer back the whole desktop, which it was allowed to see.
    if source.kind == .window {
      select(.display)
      return
    }
    // Input goes with the picture: nothing reaches a Mac the viewer cannot see. So does the Dock.
    closeActive()
    updateDock()
    // macOS 27 stops a display's capture when the Mac locks. The viewer hears about the lock (and can
    // unlock it); the picture comes back at the unlock instead of ending here.
    let current = generation
    screenLock.lockedSoon { [weak self] locked in
      guard let self, !self.closed, current == self.generation, self.active == nil else { return }
      if locked, source.kind == .display {
        self.stoppedByLock = source
        self.screenLock.checkNow()
      } else {
        self.sendError("source_stopped", message)
      }
    }
  }

  private func resumeAfterLock() {
    guard let source = stoppedByLock, !closed, active == nil else { return }
    select(source)
  }

  private func announce(_ source: StreamSource) {
    let viewerName = hello?.viewerName ?? ""
    switch source {
    case let .window(windowId):
      let entry = (try? LHWindows.list())?.first { $0.windowId == UInt32(windowId) }
      let name = entry.map { [$0.app, $0.title].filter { !$0.isEmpty }.joined(separator: " — ") } ?? ""
      options.onPublishing?(viewerName, PublishingSource(kind: "window", name: name))
    case let .simulator(udid):
      options.onPublishing?(viewerName, PublishingSource(kind: "simulator", name: simulatorNames[udid] ?? udid))
    case let .android(serial):
      options.onPublishing?(viewerName, PublishingSource(kind: "android", name: phoneNames[serial] ?? serial))
    default:
      options.onPublishing?(viewerName, PublishingSource(kind: "display", name: nil))
    }
  }

  private func closeActive() {
    guard let current = active else { return }
    active = nil
    access.update(desktopAllowed: desktopAllowed, active: nil, link: link)
    access.deviceClipboard = nil
    if windowStreams.isEmpty { cursor.stop() }
    audioGate.enabled = false
    current.watcher?.cancel()
    current.capture.close()
    current.input?.close()
    current.device?.close()
    current.tap?.close()
    if !closed { options.onPublishing?(hello?.viewerName ?? "", nil) }
  }

  /// A Dock launch attaches to existing windows first. Only ask Launch Services once, then
  /// wait for the app to create a capturable window without blocking the control queue.
  private func resolveLaunch(_ bundleId: String, attemptsLeft: Int? = nil) {
    guard !closed, desktopAllowed else { return }
    let pids = WindowControl.runningPIDs(bundleId: bundleId)
    let matches: [WindowEntry]
    do {
      matches = pids.isEmpty ? [] : try windowList { pids.contains($0.pid) && $0.bundleId == bundleId }.windows
    } catch {
      finishLaunch(bundleId, failure: .listFailed)
      return
    }
    if !matches.isEmpty {
      finishLaunch(bundleId, windows: matches)
    } else if let attemptsLeft {
      guard attemptsLeft > 0 else {
        finishLaunch(bundleId, failure: .noWindow)
        return
      }
      queue.asyncAfter(deadline: .now() + 0.5) { [weak self] in
        self?.resolveLaunch(bundleId, attemptsLeft: attemptsLeft - 1)
      }
    } else {
      WindowControl.launch(bundleId: bundleId) { [weak self] failure in
        self?.queue.async { [weak self] in
          guard let self, !self.closed else { return }
          if let failure { self.finishLaunch(bundleId, failure: failure) }
          else { self.resolveLaunch(bundleId, attemptsLeft: 20) }
        }
      }
    }
  }

  private func finishLaunch(_ bundleId: String, windows: [WindowEntry] = [], failure: ControlMessage.Windows.LaunchFailure? = nil) {
    var result = ControlMessage.Windows(windows: windows)
    result.launchBundleId = bundleId
    result.launchFailure = failure
    session.sendControl(.windows(result))
  }

  /// Window titles are the desktop's content: listed only once the desktop is allowed.
  private func sendWindows() {
    do {
      let list = desktopAllowed ? try windowList() : .init(windows: [])
      session.sendControl(.windows(list))
    } catch {
      session.sendControl(.windows(.init(windows: [])))
      sendError("windows_unavailable", error.localizedDescription)
    }
  }

  private func windowList(matching include: (LHWindowInfo) -> Bool = { _ in true }) throws -> ControlMessage.Windows {
    let windows = try LHWindows.list().filter(include)
    let display = ScreenCapture.mainDisplayFrame
    let entries = windows.map {
      var entry = Self.entry(app: $0.app, id: Int($0.windowId), title: $0.title, bundleId: $0.bundleId)
      entry.frame = WindowFrame(x: $0.frame.minX, y: $0.frame.minY, width: $0.frame.width, height: $0.frame.height)
      return entry
    }
    return .init(windows: entries, display: WindowFrame(x: display.minX, y: display.minY, width: display.width, height: display.height))
  }

  static func entry(app: String, id: Int, title: String, bundleId: String? = nil) -> WindowEntry {
    var entry = WindowEntry(app: app.prefix(utf16: 200), id: id, title: title.prefix(utf16: 500))
    entry.bundleId = bundleId.flatMap { $0.isEmpty ? nil : $0.prefix(utf16: 255) }
    return entry
  }

  private func setQuality(_ next: StreamQuality) {
    let previous = quality
    quality = next
    guard let current = active else { return }
    switch QualityChange.between(previous, next, kind: current.source.kind) {
    case .reopen: select(current.source)
    case .retune:
      aimd.setLimits(bitrateLimits())
      current.capture.setBitrate(aimd.current)
    case .none: break
    }
  }

  /// The bitrate range on this path, which also sets how fast packets may leave.
  private func bitrateLimits() -> BitrateProfile {
    let limits = Bitrate.limit(Bitrate.profile(.display, link: link),
                               to: Bitrate.relayedCeiling(link: link, maxBitrate: quality.maxBitrate,
                                                          relayMbps: options.relayBitrateMbps))
    pacingCeiling = limits.max
    pace(Bitrate.pacing(link: link, maxBitrate: limits.max))
    return limits
  }

  private func pace(_ bitsPerSecond: Double) {
    guard Bitrate.repace(applied: pacing, to: bitsPerSecond) else { return }
    pacing = bitsPerSecond
    session.setPacing(bitsPerSecond: bitsPerSecond)
    keyframes.setPacing(bitsPerSecond)
  }

  private func onStats(_ report: StatsReport) {
    guard active != nil || !windowStreams.isEmpty else { return }
    let now = DispatchTime.now().uptimeNanoseconds.ms
    let capture = active?.capture as? ScreenCapture
    // The feedback covers every SSRC. Only compare it with one encoder when it is the sole source.
    let desktop = active?.source.kind == .display || active?.source.kind == .window
    let bytes = link == .lan && desktop && windowStreams.isEmpty ? capture?.takeFeedbackBytes() : nil
    let action = aimd.update(report, lanDesktopBytes: bytes, nowMs: now)
    pace(Bitrate.pacing(link: link, maxBitrate: pacingCeiling, lossBitrate: aimd.lossBitrate(nowMs: now)))
    if windowStreams.isEmpty {
      active?.capture.setBitrate(action.bitrate)
      if action.refresh { capture?.refreshEncoder() }
    } else {
      windowStreams.setTotal(action.bitrate)
    }
    guard now - lastEncoderReportMs >= Self.encoderReportMs else { return }
    lastEncoderReportMs = now
    var report = aimd.report(link: link, nowMs: now)
    if let pair = session.selectedPair { report.networkType = session.interfaces[pair.local] }
    report.video = capture?.takeVideoStats()
    session.sendControl(.encoder(report))
  }

  private func applyInput(_ message: InputMessage) {
    // A drag that starts during this press may be taken out of the picture (DragOutSender).
    if case let .mouse(mouse) = message, mouse.button == .left { dragOut.pressed(mouse.phase == .down) }
    if let windowId = message.windowId.map(UInt32.init) {
      guard desktopAllowed, let input = windowInput ?? active?.input, windowStreams.frame(of: windowId) != nil else { return }
      // Without a virtual display windows overlap: the one the input is for goes in front first.
      if windowStreams.inPlace, raisedWindow != windowId {
        raisedWindow = windowId
        options.focusWindow(windowId)
      }
      InputBridge.apply(message, to: input, map: { InputBridge.windowPoint(id: windowId, $0, $1) },
                        onPress: { options.focusWindow(windowId) })
      return
    }
    if let device = active?.device {
      device.apply(message)
      return
    }
    guard let current = active, let input = current.input else { return }
    switch current.source {
    case let .window(windowId):
      let id = UInt32(windowId)
      InputBridge.apply(message, to: input, map: { InputBridge.windowPoint(id: id, $0, $1) },
                        onPress: { options.focusWindow(id) })
    default:
      InputBridge.apply(message, to: input, map: { ($0, $1) })
    }
  }

  /// Where files let go at a point (0..1) of the picture would land: the window on top there, or the
  /// desktop; nothing is droppable for a viewer that may not control the desktop (files/placement.ts).
  private func dropTarget(x: Double, y: Double) -> ControlMessage.DropTarget {
    guard desktopAllowed, active?.input != nil, let frame = access.frame() else { return .init(droppable: false) }
    let global = InputBridge.windowPoint(frame, x, y)
    guard let window = LHWindows.window(at: CGPoint(x: global.x, y: global.y)) else { return .init(droppable: true) }
    let clamp = { (value: Double) in Swift.min(1, Swift.max(0, value)) }
    let left = clamp((window.frame.minX - frame.minX) / frame.width)
    let top = clamp((window.frame.minY - frame.minY) / frame.height)
    let rect = PictureRect(height: clamp((window.frame.maxY - frame.minY) / frame.height) - top,
                           width: clamp((window.frame.maxX - frame.minX) / frame.width) - left, x: left, y: top)
    return .init(app: window.app.isEmpty ? nil : window.app.prefix(utf16: 256), droppable: true, rect: rect)
  }

  /// Cursor, lock screen and sound follow the source that just opened.
  private func activateExtras(_ source: StreamSource) {
    if source.kind == .simulator || source.kind == .android {
      // Popped-out windows still show this Mac's cursor.
      if windowStreams.isEmpty { cursor.stop() }
      applyAudio()
      return
    }
    screenLock.watch()
    var width = ScreenCapture.mainDisplayFrame.width
    if case let .window(windowId) = source {
      var frame = CGRect.zero
      if LHWindows.frameOfWindow(UInt32(windowId), frame: &frame, title: nil) { width = frame.width }
    }
    cursor.watch(sourceWidth: width)
    applyAudio()
  }

  /// The desktop's sound is captured with its picture; the switch only gates it.
  private func applyAudio() {
    guard let current = active else { return }
    if case .android = current.source {
      // A phone streams no sound yet.
      session.sendControl(.audio(.init(enabled: false)))
      return
    }
    if case let .simulator(udid) = current.source {
      // A Simulator starts silent: its sound is not the viewer's desktop.
      let enabled = audioChoice ?? false
      applySimulatorAudio(udid, enabled: enabled)
      session.sendControl(.audio(.init(enabled: enabled)))
      return
    }
    let enabled = audioChoice ?? true
    audioGate.enabled = enabled
    session.sendControl(.audio(.init(enabled: enabled)))
  }

  /// The password is the desktop's key: typed only for a viewer already shown the desktop.
  private func unlockScreen(_ password: String) {
    guard Self.mayUnlock(desktopAllowed: desktopAllowed, showing: active?.source, stoppedByLock: stoppedByLock,
                         accessibility: SystemInput.hasAccessibilityAccess) else {
      session.sendControl(.unlockResult(.init(outcome: .notAllowed)))
      return
    }
    screenLock.unlock(password)
  }

  /// macOS 27 stops the display's capture at the lock (`captureStopped` closes it and keeps `stoppedByLock`),
  /// so the desktop the viewer was shown counts until the unlock opens it again.
  static func mayUnlock(desktopAllowed: Bool, showing: StreamSource?, stoppedByLock: StreamSource?, accessibility: Bool) -> Bool {
    desktopAllowed && (showing != nil || stoppedByLock != nil) && accessibility
  }

  func sendError(_ code: String, _ message: String) {
    session.sendControl(.error(.init(code: code, message: message)))
  }
}

