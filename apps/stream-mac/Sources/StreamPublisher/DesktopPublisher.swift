import Foundation
import MacMediaFacade
import StreamProtocol

public struct ConsentAnswer: Equatable, Sendable {
  public var granted: Bool
  /// A credential to hand the viewer: its user allowed it from now on.
  public var credential: String?
  public init(granted: Bool, credential: String? = nil) { self.granted = granted; self.credential = credential }
}

/// What is streamed, for the streaming indicator on this Mac.
public struct PublishingSource: Equatable, Sendable {
  public var kind: String
  public var name: String?
}

public struct DesktopPublisherOptions: Sendable {
  /// Whether this viewer may see the desktop, presenting its unattended credential.
  public var requestConsent: @Sendable (_ viewerName: String, _ credential: String?) async -> ConsentAnswer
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
  /// The plan's file limit while the session goes through the relay.
  public var relayFileBytes: Int?
  /// The titles of the windows streamed on their own, whenever they change (the menu bar lists them).
  public var onWindows: (@Sendable (_ titles: [String]) -> Void)?
  /// Whether someone is using this Mac; the hardware input check outside tests.
  public var localActive: (@Sendable () -> Bool)?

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
  private struct Active {
    var source: StreamSource
    var capture: ScreenCapture
    var input: PointerKeyboard?
    var watcher: DispatchSourceTimer?
  }

  private static let encoderReportMs = 1000.0
  private static let watchIntervalMs = 1000

  private let session: PublisherSession
  private let options: DesktopPublisherOptions
  private let queue = DispatchQueue(label: "lobehub.stream.publisher")

  // Only on `queue`.
  private var hello: ControlMessage.Hello?
  private var quality = StreamQuality()
  private var desktopAllowed = false
  private var generation = 0
  private var active: Active?
  private var aimd = AimdController(Bitrate.profile(.display, link: nil))
  private var link: StreamLink?
  private var lastEncoderReportMs = -Double.infinity
  private var closed = false
  /// The viewer's sound switch, once it has used it; until then the desktop has sound.
  private var audioChoice: Bool?
  private let audioGate = AudioGate()
  private lazy var cursor = CursorWatch(queue: queue) { [weak self] message in self?.session.sendControl(message) }
  private lazy var screenLock = ScreenLockGuard(queue: queue) { [weak self] message in self?.session.sendControl(message) }
  /// What the clipboard and files queues may know of the control queue's state.
  private let access = Access()
  private let clipboardQueue = DispatchQueue(label: "lobehub.stream.clipboard")
  private var clipboard: ClipboardServer!
  private var files: FileReceiver!
  /// Windows streamed beside the selected source, for a viewer that said `windows: true`.
  private var windowStreams: WindowStreams!
  /// Input for windows streamed on their own, when no window or desktop is selected.
  private var windowInput: PointerKeyboard?
  private var raisedWindow: UInt32?
  private let activity = LocalActivity()
  private var peerActive = false
  private var activityTimer: DispatchSourceTimer?
  /// Someone is at this Mac: windows are not raised or focused for the viewer.
  private var localActive: Bool { options.localActive?() ?? activity.active }

  public init(session: PublisherSession, options: DesktopPublisherOptions) {
    self.session = session
    self.options = options
    session.onControl = { [weak self] message in self?.queue.async { self?.onControl(message) } }
    session.onInput = { [weak self] message in self?.queue.async { self?.applyInput(message) } }
    session.onStats = { [weak self] report in self?.queue.async { self?.onStats(report) } }
    session.onKeyframeRequest = { [weak self] in self?.queue.async { self?.active?.capture.requestKeyframe() } }
    windowStreams = WindowStreams(session: session, queue: queue)
    windowStreams.onMainShare = { [weak self] bitrate in self?.active?.capture.setBitrate(bitrate) }
    windowStreams.onWindowsChanged = { [weak self] titles in self?.options.onWindows?(titles) }
    session.onStreamKeyframeRequest = { [weak self] ssrc in self?.queue.async { self?.windowStreams.requestKeyframe(ssrc: ssrc) } }

    let access = access
    let send: (ClipboardWire) -> Void = { [session] wire in session.sendClipboard(wire.data, binary: wire.binary) }
    clipboard = ClipboardServer(
      backend: { [pasteboard = options.pasteboard] in access.streamingDesktop ? pasteboard : nil },
      send: send,
      sync: PublisherClipboardSync(queue: clipboardQueue, allowed: { access.desktopAllowed && access.streamingDesktop },
                                   pasteboard: options.pasteboard, send: send))
    var placer: (@Sendable ([URL], (x: Double, y: Double)) async -> DropOutcome)?
    if let place = options.place {
      placer = { (files: [URL], point: (x: Double, y: Double)) async -> DropOutcome in
        // Dropping moves this Mac's pointer: only for a viewer allowed to control its desktop.
        guard access.desktopAllowed && access.canControl, let frame = access.frame() else { return DropOutcome(dropped: false) }
        let global = InputBridge.windowPoint(frame, point.x, point.y)
        return await place(files, CGPoint(x: global.x, y: global.y))
      }
    }
    let relayFileBytes = options.relayFileBytes
    files = FileReceiver(
      directory: options.downloads,
      allowed: { access.desktopAllowed && access.streamingDesktop },
      maxBytes: { access.link == .relay ? relayFileBytes : nil },
      place: placer,
      reveal: options.reveal,
      send: { [session] data in session.sendFiles(data) })
    session.onClipboard = { [weak self] data, binary in
      self?.clipboardQueue.async { self?.clipboard.onMessage(data, binary: binary) }
    }
    session.onFiles = { [weak self] data, binary in self?.files.onMessage(data, binary: binary) }
  }

  /// The person at this Mac took the streamed windows back (menu bar): they return where they were
  /// and stop streaming; the viewer closes them.
  public func takeBackWindows() {
    queue.async { self.windowStreams.closeAll(notify: true) }
  }

  public func close() {
    queue.sync {
      closed = true
      generation += 1
      closeActive()
      activityTimer?.cancel()
      windowStreams.closeAll()
      windowInput?.close()
      windowInput = nil
      screenLock.close()
    }
    clipboardQueue.sync { clipboard.close() }
    files.close()
  }

  // MARK: - Control

  private func onControl(_ message: ControlMessage) {
    guard !closed else { return }
    switch message {
    case let .hello(next):
      hello = next
      watchActivity()
      options.onPublishing?(next.viewerName, nil)
      // Simulators and phones stream from the LobeHub app; this publisher has the desktop only.
      var sources = ControlMessage.Sources(display: .init(available: true), simulators: [])
      sources.windows = true
      session.sendControl(.sources(sources))
    case let .select(selection): select(selection.source)
    case .listWindows: sendWindows()
    case let .quality(next): setQuality(next)
    case let .audio(choice):
      audioChoice = choice.enabled
      applyAudio()
    case let .unlock(request): unlockScreen(request.password)
    case let .dropHover(point): session.sendControl(.dropTarget(dropTarget(x: point.x, y: point.y)))
    case let .openWindow(ref): openWindow(UInt32(ref.windowId))
    case let .closeWindow(ref): windowStreams.close(UInt32(ref.windowId), notify: false)
    case let .focusWindow(ref):
      guard desktopAllowed, windowStreams.frame(of: UInt32(ref.windowId)) != nil else { return }
      if !localActive { _ = LHWindows.focusWindow(UInt32(ref.windowId)) }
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
    case let .launchApp(app):
      guard hello?.windows == true else { return }
      // Opening a proxy app from the Dock: the app comes up there, then its windows are listed.
      withConsent { [self] in
        guard WindowControl.launch(bundleId: app.bundleId) else {
          sendError("app_unavailable", "That app is not on the streamed Mac.")
          sendWindows()
          return
        }
        queue.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.sendWindows() }
      }
    default: break
    }
  }

  /// Streams one more window on its own SSRC, after the same consent as selecting a source.
  private func openWindow(_ windowId: UInt32) {
    guard hello?.windows == true else { return }
    withConsent { [self] in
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
        try windowStreams.open(windowId, options: .init(codec: hello?.decoders.hevc == true ? .h265 : .h264,
                                                        scale: quality.scale, viewport: viewport))
        if windowInput == nil { windowInput = options.openInput(true) }
      } catch WindowStreams.Failure.tooMany {
        sendError("too_many_windows", "Close a window from this Mac first: \(WindowStreams.slots) stream at once.")
      } catch {
        sendError("source_unavailable", "The window is no longer open on the streamed Mac.")
      }
    }
  }

  private func select(_ source: StreamSource) {
    generation += 1
    let current = generation
    guard source.kind == .display || source.kind == .window else {
      sendError("source_unavailable", "This Mac streams its desktop and windows here; choose one of those.")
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
    let ask = options.requestConsent
    Task {
      let answer = await ask(viewerName, credential)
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
    }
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

  private func openNow(_ source: StreamSource) {
    closeActive()
    do {
      active = try open(source)
      access.update(desktopAllowed: desktopAllowed, active: active.map { ($0.source, $0.input != nil) }, link: link)
      announce(source)
      activateExtras(source)
    } catch let failure as SourceFailure {
      sendError(failure.code, failure.message)
    } catch {
      sendError("source_unavailable", "\(error)")
    }
  }

  private struct SourceFailure: Error { var code: String; var message: String }

  private func open(_ source: StreamSource) throws -> Active {
    guard ScreenCapture.hasScreenRecordingAccess || LHDisplay.requestScreenRecordingAccess() else {
      options.onPermissionNeeded?("screen")
      throw SourceFailure(code: "screen_recording_denied", message: "LobeHub is not allowed to record the screen of the streamed Mac. Allow it under Privacy & Security → Screen Recording there.")
    }
    let codec: VideoCodec = hello?.decoders.hevc == true ? .h265 : .h264
    session.useCodec(codec)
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
      onFrame: { [session] frame in
        selected.announce(width: frame.width, height: frame.height)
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
      _ = LHWindows.focusWindow(UInt32(windowId))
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

  private func captureStopped(_ source: StreamSource, _ message: String) {
    guard active?.source == source else { return }
    // A closed window hands the viewer back the whole desktop, which it was allowed to see.
    if source.kind == .window {
      select(.display)
      return
    }
    // Input goes with the picture: nothing reaches a Mac the viewer cannot see.
    closeActive()
    sendError("source_stopped", message)
  }

  private func announce(_ source: StreamSource) {
    let viewerName = hello?.viewerName ?? ""
    switch source {
    case let .window(windowId):
      let entry = (try? LHWindows.list())?.first { $0.windowId == UInt32(windowId) }
      let name = entry.map { [$0.app, $0.title].filter { !$0.isEmpty }.joined(separator: " — ") } ?? ""
      options.onPublishing?(viewerName, PublishingSource(kind: "window", name: name))
    default:
      options.onPublishing?(viewerName, PublishingSource(kind: "display", name: nil))
    }
  }

  private func closeActive() {
    guard let current = active else { return }
    active = nil
    access.update(desktopAllowed: desktopAllowed, active: nil, link: link)
    cursor.stop()
    audioGate.enabled = false
    current.watcher?.cancel()
    current.capture.close()
    current.input?.close()
    if !closed { options.onPublishing?(hello?.viewerName ?? "", nil) }
  }

  /// Window titles are the desktop's content: listed only once the desktop is allowed.
  private func sendWindows() {
    guard desktopAllowed else {
      session.sendControl(.windows(.init(windows: [])))
      return
    }
    do {
      let windows = try LHWindows.list()
      let display = ScreenCapture.mainDisplayFrame
      session.sendControl(.windows(.init(windows: windows.map {
        var entry = Self.entry(app: $0.app, id: Int($0.windowId), title: $0.title, bundleId: $0.bundleId)
        entry.frame = WindowFrame(x: $0.frame.minX, y: $0.frame.minY, width: $0.frame.width, height: $0.frame.height)
        return entry
      }, display: WindowFrame(x: display.minX, y: display.minY, width: display.width, height: display.height))))
    } catch {
      session.sendControl(.windows(.init(windows: [])))
      sendError("windows_unavailable", error.localizedDescription)
    }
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
    session.setPacing(bitsPerSecond: Bitrate.pacing(link: link, maxBitrate: limits.max))
    return limits
  }

  private func onStats(_ report: StatsReport) {
    guard active != nil || !windowStreams.isEmpty else { return }
    let now = DispatchTime.now().uptimeNanoseconds.ms
    let bitrate = aimd.update(CongestionSignal(report), nowMs: now)
    // With windows streamed beside it, the budget is shared by focus.
    if windowStreams.isEmpty { active?.capture.setBitrate(bitrate) } else { windowStreams.setTotal(bitrate) }
    guard now - lastEncoderReportMs >= Self.encoderReportMs else { return }
    lastEncoderReportMs = now
    session.sendControl(.encoder(.init(bitrate: aimd.current, link: link)))
  }

  private func applyInput(_ message: InputMessage) {
    if let windowId = message.windowId.map(UInt32.init) {
      guard desktopAllowed, let input = windowInput ?? active?.input, windowStreams.frame(of: windowId) != nil else { return }
      let someoneHere = localActive
      // Without a virtual display windows overlap: the one the input is for goes in front first.
      if windowStreams.inPlace, raisedWindow != windowId, !someoneHere {
        raisedWindow = windowId
        _ = LHWindows.focusWindow(windowId)
      }
      activity.markOurs()
      InputBridge.apply(message, to: input, map: { [windowStreams] x, y in
        windowStreams?.frame(of: windowId).map { InputBridge.windowPoint($0, x, y) }
      }, onPress: { if !someoneHere { _ = LHWindows.focusWindow(windowId) } })
      return
    }
    guard let current = active, let input = current.input else { return }
    switch current.source {
    case let .window(windowId):
      let id = UInt32(windowId)
      let someoneHere = localActive
      activity.markOurs()
      InputBridge.apply(message, to: input, map: { x, y in
        var frame = CGRect.zero
        return LHWindows.frameOfWindow(id, frame: &frame, title: nil) ? InputBridge.windowPoint(frame, x, y) : nil
      }, onPress: { if !someoneHere { _ = LHWindows.focusWindow(id) } })
    default:
      activity.markOurs()
      InputBridge.apply(message, to: input, map: { ($0, $1) })
    }
  }

  /// Every half second: whether someone is using this Mac changed; the viewer is told.
  private func watchActivity() {
    guard activityTimer == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 0.5, repeating: 0.5)
    timer.setEventHandler { [weak self] in
      guard let self, !self.closed else { return }
      let now = self.localActive
      guard now != self.peerActive else { return }
      self.peerActive = now
      self.session.sendControl(.peerActivity(.init(active: now)))
    }
    activityTimer = timer
    timer.resume()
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
    guard active != nil else { return }
    let enabled = audioChoice ?? true
    audioGate.enabled = enabled
    session.sendControl(.audio(.init(enabled: enabled)))
  }

  /// The password is the desktop's key: typed only for a viewer already shown the desktop.
  private func unlockScreen(_ password: String) {
    guard desktopAllowed, active != nil, SystemInput.hasAccessibilityAccess else {
      session.sendControl(.unlockResult(.init(outcome: .notAllowed)))
      return
    }
    screenLock.unlock(password)
  }

  private func sendError(_ code: String, _ message: String) {
    session.sendControl(.error(.init(code: code, message: message)))
  }
}

/// Tells the viewer the picture's codec and size with its first frame, and again when the size
/// changes: the viewer reconfigures its decoder on it.
private final class SelectedOnce: @unchecked Sendable {
  private let lock = NSLock()
  private var size: (Int, Int)?
  private let session: PublisherSession
  private let codec: VideoCodec
  private let source: StreamSource

  init(session: PublisherSession, codec: VideoCodec, source: StreamSource) {
    self.session = session; self.codec = codec; self.source = source
  }

  func announce(width: Int, height: Int) {
    let changed = lock.withLock { () -> Bool in
      guard size?.0 != width || size?.1 != height else { return false }
      size = (width, height)
      return true
    }
    if changed {
      session.sendControl(.selected(.init(codec: codec == .h264 ? .h264 : .hevc, height: height, source: source, width: width)))
    }
  }
}

private extension UInt64 {
  var ms: Double { Double(self) / 1_000_000 }
}

/// Whether captured sound goes out; read on the audio queue, set on the control queue.
private final class AudioGate: @unchecked Sendable {
  private let lock = NSLock()
  private var value = false
  var enabled: Bool {
    get { lock.withLock { value } }
    set { lock.withLock { value = newValue } }
  }
}

/// The control queue's state as the clipboard and files queues may read it.
private final class Access: @unchecked Sendable {
  private let lock = NSLock()
  private var allowed = false
  private var source: StreamSource?
  private var control = false
  private var currentLink: StreamLink?

  func update(desktopAllowed: Bool, active: (StreamSource, Bool)?, link: StreamLink?) {
    lock.withLock {
      allowed = desktopAllowed
      source = active?.0
      control = active?.1 ?? false
      currentLink = link
    }
  }

  var desktopAllowed: Bool { lock.withLock { allowed } }
  var canControl: Bool { lock.withLock { control } }
  var link: StreamLink? { lock.withLock { currentLink } }
  var streamingDesktop: Bool {
    lock.withLock { source.map { $0.kind == .display || $0.kind == .window } ?? false }
  }

  /// Where what is streamed is now, in global points.
  func frame() -> CGRect? {
    switch lock.withLock({ source }) {
    case .display: return ScreenCapture.mainDisplayFrame
    case let .window(windowId):
      var frame = CGRect.zero
      return LHWindows.frameOfWindow(UInt32(windowId), frame: &frame, title: nil) ? frame : nil
    default: return nil
    }
  }
}

/// Shows a saved file in Finder for the person at this Mac.
private func NSWorkspaceReveal(_ file: URL) {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
  process.arguments = ["-R", file.path]
  try? process.run()
}
