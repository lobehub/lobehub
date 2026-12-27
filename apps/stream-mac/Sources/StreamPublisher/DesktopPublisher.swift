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

  public init(session: PublisherSession, options: DesktopPublisherOptions) {
    self.session = session
    self.options = options
    session.onControl = { [weak self] message in self?.queue.async { self?.onControl(message) } }
    session.onInput = { [weak self] message in self?.queue.async { self?.applyInput(message) } }
    session.onStats = { [weak self] report in self?.queue.async { self?.onStats(report) } }
    session.onKeyframeRequest = { [weak self] in self?.queue.async { self?.active?.capture.requestKeyframe() } }
  }

  public func close() {
    queue.sync {
      closed = true
      generation += 1
      closeActive()
      screenLock.close()
    }
  }

  // MARK: - Control

  private func onControl(_ message: ControlMessage) {
    guard !closed else { return }
    switch message {
    case let .hello(next):
      hello = next
      options.onPublishing?(next.viewerName, nil)
      // Simulators and phones stream from the LobeHub app; this publisher has the desktop only.
      session.sendControl(.sources(.init(display: .init(available: true), simulators: [])))
    case let .select(selection): select(selection.source)
    case .listWindows: sendWindows()
    case let .quality(next): setQuality(next)
    case let .audio(choice):
      audioChoice = choice.enabled
      applyAudio()
    case let .unlock(request): unlockScreen(request.password)
    default: break
    }
  }

  private func select(_ source: StreamSource) {
    generation += 1
    let current = generation
    guard source.kind == .display || source.kind == .window else {
      sendError("source_unavailable", "This Mac streams its desktop and windows here; choose one of those.")
      return
    }
    if desktopAllowed {
      openSelected(source)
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
        // A newer selection superseded this one while the person at the Mac decided.
        guard current == self.generation else { return }
        if answer.granted {
          self.openSelected(source)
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
      session.sendControl(.windows(.init(windows: windows.map { Self.entry(app: $0.app, id: Int($0.windowId), title: $0.title) })))
    } catch {
      session.sendControl(.windows(.init(windows: [])))
      sendError("windows_unavailable", error.localizedDescription)
    }
  }

  static func entry(app: String, id: Int, title: String) -> WindowEntry {
    WindowEntry(app: app.prefix(utf16: 200), id: id, title: title.prefix(utf16: 500))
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
    guard let current = active else { return }
    let now = DispatchTime.now().uptimeNanoseconds.ms
    current.capture.setBitrate(aimd.update(CongestionSignal(report), nowMs: now))
    guard now - lastEncoderReportMs >= Self.encoderReportMs else { return }
    lastEncoderReportMs = now
    session.sendControl(.encoder(.init(bitrate: aimd.current, link: link)))
  }

  private func applyInput(_ message: InputMessage) {
    guard let current = active, let input = current.input else { return }
    switch current.source {
    case let .window(windowId):
      let id = UInt32(windowId)
      InputBridge.apply(message, to: input, map: { x, y in
        var frame = CGRect.zero
        return LHWindows.frameOfWindow(id, frame: &frame, title: nil) ? InputBridge.windowPoint(frame, x, y) : nil
      }, onPress: { _ = LHWindows.focusWindow(id) })
    default:
      InputBridge.apply(message, to: input, map: { ($0, $1) })
    }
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
