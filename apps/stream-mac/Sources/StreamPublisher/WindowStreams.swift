import AppKit
import CoreGraphics
import Foundation
import MacMediaFacade
import StreamProtocol

/// The windows a viewer that said `windows: true` streams beside the selected source (protocol
/// Windowing): each its own capture, hardware encoder and SSRC on the one video track. One AIMD
/// budget is shared by focus: the window in front gets the most, the rest a fraction (a window that
/// does not change sends no frames at all). Everything runs on the publisher's queue.
final class WindowStreams: @unchecked Sendable {
  static let firstSsrc: UInt32 = 0x4c4f_4300
  /// The offer declares this many window SSRCs (PublisherPeer.h), so as many windows stream at once.
  static let slots: UInt32 = 16
  /// How a background window's share compares with the focused one's.
  static let backgroundWeight = 0.3
  /// How often a streamed window's frame is looked at: moves are reported, a new size updates the capture.
  static let watchInterval: DispatchTimeInterval = .milliseconds(50)

  struct Options {
    var alpha = false
    var codec: VideoCodec
    var scale: Int?
    var viewport: CaptureSize.Size?
  }

  private final class Stream {
    let windowId: UInt32
    let ssrc: UInt32
    let options: Options
    /// The app it belongs to; the window that carries that app's sound has `audioSsrc`.
    var bundleId: String?
    var audioSsrc: UInt32?
    /// Which capture is current: a replaced one that reports stopping is not the window closing.
    var generation: UUID
    var capture: ScreenCapture
    var resizing = false
    var frame: CGRect
    /// Its buttons from its top left and the title bar colour around them (TitleBarButtons).
    var buttons: CGRect?
    /// Where they are while it is captured: macOS badges that spot.
    var badge: CGRect?
    var buttonsBackground: String?
    var cornerRadius: Double?
    init(windowId: UInt32, ssrc: UInt32, options: Options, capture: ScreenCapture, frame: CGRect, generation: UUID) {
      self.generation = generation
      self.windowId = windowId; self.ssrc = ssrc; self.options = options; self.capture = capture; self.frame = frame
    }
  }

  /// Tells the viewer which SSRC carries a window, again whenever its picture changes size.
  private final class Announcer: @unchecked Sendable {
    private let lock = NSLock()
    private var size: (Int, Int)?
    private var mask: Data?
    func changed(_ width: Int, _ height: Int, alpha: Data?) -> Bool {
      lock.withLock {
        guard size?.0 != width || size?.1 != height || mask != alpha else { return false }
        mask = alpha
        size = (width, height)
        return true
      }
    }
  }

  private let session: PublisherSession
  private let queue: DispatchQueue
  private var streams: [UInt32: Stream] = [:]
  private var nextSsrc = WindowStreams.firstSsrc
  private var focused: UInt32?
  private var total = 4_000_000
  private var timer: DispatchSourceTimer?
  private var tracker: WindowTracker!
  // Includes announced popups still waiting for the viewer's open-window.
  private var parents: [UInt32: UInt32] = [:]
  private var owners: [UInt32: pid_t] = [:]
  /// The main source's share of the budget, which the publisher applies to its own capture.
  var onMainShare: ((Int) -> Void)?
  /// The streamed windows' titles changed (one opened or closed).
  var onWindowsChanged: (([String]) -> Void)?
  private var titles: [UInt32: String] = [:]
  static let firstAudioSsrc: UInt32 = 0x4c4f_4400
  static let audioSlots: UInt32 = 16

  private let placement: WindowPlacement
  private var sentPlacement: WindowPlacement.Mode?

  /// Streamed windows are on a display of their own; when not, the one getting input is raised.
  var inPlace: Bool { placement.mode == .inPlace }
  var streamedIds: Set<UInt32> { Set(streams.keys) }

  init(session: PublisherSession, queue: DispatchQueue, placement: WindowPlacement = .live()) {
    self.session = session
    self.queue = queue
    self.placement = placement
    tracker = WindowTracker(queue: queue, streamed: { [weak self] in
      self.map { Dictionary(uniqueKeysWithValues: $0.streams.map { ($0.key, $0.value.frame) }) } ?? [:]
    }, onEvent: { [weak self] event in self?.tracked(event) })
    tracker.buttons = { [weak self] in
      guard let self else { return [:] }
      return self.streams.compactMapValues { stream in (stream.badge ?? stream.buttons).map { $0.offsetBy(dx: stream.frame.minX, dy: stream.frame.minY) } }
    }
  }

  var isEmpty: Bool { streams.isEmpty }
  var windowIds: [UInt32] { Array(streams.keys) }

  /// Starts streaming `windowId`; the viewer learns its SSRC from `window-stream` with the first frame.
  func open(_ windowId: UInt32, options: Options) throws {
    guard streams[windowId] == nil else { return }
    // An opted-in popup can disappear before its open-window makes the round trip.
    guard !options.alpha || parents[windowId] != nil else { throw Failure.gone }
    var frame = CGRect.zero
    guard LHWindows.frameOfWindow(windowId, frame: &frame, title: nil) else { throw Failure.gone }
    // Its app is followed before anything else: a window it opens while this one's capture starts is news.
    let owner = LHWindows.owner(ofWindow: windowId)
    if owner > 0 {
      owners[windowId] = owner
      tracker.follow(Set(owners.values))
    }
    guard let ssrc = takeSsrc() else {
      forget(windowId)
      throw Failure.tooMany
    }
    guard session.addStream(ssrc: ssrc, codec: options.codec) else {
      forget(windowId)
      throw Failure.ssrc
    }
    // The app's sound comes with its first streamed window.
    let bundleId = owner > 0 ? NSRunningApplication(processIdentifier: owner)?.bundleIdentifier : nil
    let audioSsrc = bundleId.flatMap { bundle in streams.values.contains { $0.bundleId == bundle } ? nil : takeAudioSsrc() }
    // Read before capturing: macOS moves an app's own button placement back to its default meanwhile.
    let before = parents[windowId] == nil ? TitleBarButtons.find(windowId: windowId, frame: frame) : nil
    TitleBarButtons.remember(before, for: bundleId)
    do {
      let generation = UUID()
      let capture = try makeCapture(windowId, ssrc: ssrc, frame: frame, options: options, bitrate: share(of: windowId, adding: true),
                                    generation: generation, audioSsrc: audioSsrc)
      let stream = Stream(windowId: windowId, ssrc: ssrc, options: options, capture: capture, frame: frame, generation: generation)
      stream.bundleId = bundleId
      stream.audioSsrc = audioSsrc
      if parents[windowId] == nil { stream.buttons = TitleBarButtons.choose(read: before, remembered: TitleBarButtons.remembered(bundleId)) }
      streams[windowId] = stream
      if let audioSsrc, let bundleId { session.sendControl(.appAudio(.init(bundleId: bundleId, ssrc: Int(audioSsrc)))) }
    } catch {
      if let audioSsrc { session.removeAudioStream(ssrc: audioSsrc) }
      session.removeStream(ssrc: ssrc)
      forget(windowId)
      throw error
    }
    rebalance()
    startWatching()
    var title: NSString?
    var ignored = CGRect.zero
    _ = LHWindows.frameOfWindow(windowId, frame: &ignored, title: &title)
    titles[windowId] = (title as String?).flatMap { $0.isEmpty ? nil : $0 } ?? NSRunningApplication(processIdentifier: owner)?.localizedName ?? "Window"
    onWindowsChanged?(titles.keys.sorted().compactMap { titles[$0] })
    // The viewer places its window where this one was; moving it onto the virtual display is not news.
    guard let stream = streams[windowId] else { return }
    if let parent = parents[windowId] {
      _ = placement.adopt(windowId, parent: parent)
      sendFrame(stream, placement.reported(windowId, frame))
      return
    }
    sendFrame(stream, frame)
    findButtons(windowId, reported: frame)
    // macOS moves the buttons once the capture is running: look again for where the badge went.
    queue.asyncAfter(deadline: .now() + 1) { [weak self] in
      guard let self, let stream = self.streams[windowId] else { return }
      self.findButtons(windowId, reported: self.placement.reported(windowId, stream.frame))
    }
    measureCorners(windowId)
    if let landed = placement.adopt(windowId) { update(stream, frame: landed) }
    if sentPlacement != placement.mode {
      sentPlacement = placement.mode
      session.sendControl(.windowPlacement(.init(mode: placement.mode == .virtual ? .virtual : .inPlace)))
    }
  }

  /// Stops streaming it; `notify` tells the viewer it is gone (the window closed on this Mac).
  func close(_ windowId: UInt32, notify: Bool) {
    let announced = parents.removeValue(forKey: windowId) != nil
    for child in parents.filter({ $0.value == windowId }).keys { close(child, notify: true) }
    let removed = streams.removeValue(forKey: windowId)
    // Stop showing a dismissed popup before ScreenCaptureKit drains the encoder.
    if notify && (announced || removed != nil) { session.sendControl(.windowClosed(.init(windowId: Int(windowId)))) }
    guard let stream = removed else { return }
    stream.capture.close()
    session.removeStream(ssrc: stream.ssrc)
    placement.release(windowId)
    if let audioSsrc = stream.audioSsrc {
      // Another window of the app carries its sound on; with none left the sound stops.
      if let heir = streams.values.first(where: { $0.bundleId == stream.bundleId }) {
        heir.audioSsrc = audioSsrc
        reopen(heir)
      } else {
        session.removeAudioStream(ssrc: audioSsrc)
      }
    }
    if focused == windowId { focused = nil }
    forget(windowId)
    if titles.removeValue(forKey: windowId) != nil { onWindowsChanged?(titles.keys.sorted().compactMap { titles[$0] }) }
    if streams.isEmpty { timer?.cancel(); timer = nil }
    rebalance()
  }

  func closeAll(notify: Bool = false) {
    for windowId in Array(streams.keys) { close(windowId, notify: notify) }
    placement.releaseAll()
    tracker.stop()
  }

  /// The viewer brought this window to the front: it gets the largest share.
  func focus(_ windowId: UInt32?) {
    focused = windowId.flatMap { streams[$0] == nil ? nil : $0 }
    rebalance()
  }

  /// The session's budget changed (AIMD).
  func setTotal(_ bitsPerSecond: Int) {
    total = bitsPerSecond
    rebalance()
  }

  func requestKeyframe(ssrc: UInt32) {
    streams.values.first { $0.ssrc == ssrc }?.capture.requestKeyframe()
  }

  /// The window's frame in global points, for input aimed at it.
  func frame(of windowId: UInt32) -> CGRect? { streams[windowId]?.frame }

  /// Bits per second for each stream and for the main source: focus decides.
  static func allocate(total: Int, windows: [UInt32], focused: UInt32?) -> (main: Int, windows: [UInt32: Int]) {
    let mainWeight = focused == nil ? 1.0 : backgroundWeight
    let weights = Dictionary(uniqueKeysWithValues: windows.map { ($0, $0 == focused ? 1.0 : backgroundWeight) })
    let sum = mainWeight + weights.values.reduce(0, +)
    let unit = Double(total) / sum
    return (Int(unit * mainWeight), weights.mapValues { Int(unit * $0) })
  }

  // MARK: -

  private func forget(_ windowId: UInt32) {
    owners[windowId] = nil
    tracker.follow(Set(owners.values))
  }

  /// A new window of a followed app: the viewer's proxy for that app decides to show it.
  private func tracked(_ event: WindowTracker.Event) {
    guard case let .opened(window, parent) = event else {
      // A dismissed menu may still have a queryable frame after becoming invisible.
      // Normal windows can be minimized, so only retire tracked children here.
      if case let .closed(id) = event, parents[id] != nil { close(id, notify: true) }
      return
    }
    if let parent {
      guard streams[parent] != nil else { return }
      parents[window.id] = parent
    }
    var title: NSString?
    var frame = window.frame
    _ = LHWindows.frameOfWindow(window.id, frame: &frame, title: &title)
    let app = NSRunningApplication(processIdentifier: window.pid)
    let entry = DesktopPublisher.entry(app: app?.localizedName ?? "", id: Int(window.id), title: (title as String?) ?? "",
                                       bundleId: app?.bundleIdentifier)
    // A menu's window has room for its shadow around the menu: the viewer leaves it out.
    let content = parent == nil ? nil : WindowTracker.content(of: window, among: WindowTracker.allWindows(of: window.pid))
    session.sendControl(.windowOpened(.init(window: entry, frame: .init(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height),
                                            parentId: parent.map(Int.init),
                                            content: content.map { .init(x: $0.minX, y: $0.minY, width: $0.width, height: $0.height) })))
  }

  enum Failure: Error { case gone, ssrc, tooMany }

  /// The next free SSRC of the pool, in turn, so a closed window's is reused last.
  private func takeSsrc() -> UInt32? {
    let used = Set(streams.values.map(\.ssrc))
    for step in 0..<Self.slots {
      let ssrc = Self.firstSsrc + (nextSsrc - Self.firstSsrc + step) % Self.slots
      if !used.contains(ssrc) {
        nextSsrc = Self.firstSsrc + (ssrc - Self.firstSsrc + 1) % Self.slots
        return ssrc
      }
    }
    return nil
  }

  private func share(of windowId: UInt32, adding: Bool) -> Int {
    let ids = adding ? windowIds + [windowId] : windowIds
    return Self.allocate(total: total, windows: ids, focused: focused).windows[windowId] ?? total / 4
  }

  private func rebalance() {
    let shares = Self.allocate(total: total, windows: windowIds, focused: focused)
    for (windowId, bitrate) in shares.windows { streams[windowId]?.capture.setBitrate(bitrate) }
    onMainShare?(shares.main)
  }

  private func takeAudioSsrc() -> UInt32? {
    let used = Set(streams.values.compactMap(\.audioSsrc))
    for slot in 0..<Self.audioSlots where !used.contains(Self.firstAudioSsrc + slot) {
      let ssrc = Self.firstAudioSsrc + slot
      if session.addAudioStream(ssrc: ssrc) { return ssrc }
    }
    return nil
  }

  private func captureSize(_ frame: CGRect, options: Options) -> CaptureSize.Size {
    let displayFrame = ScreenCapture.mainDisplayFrame
    return CaptureSize.fitWindow(frame: frame, displayPixelWidth: Int(ScreenCapture.mainDisplayPixels.width),
                                  displayWidth: displayFrame.width, scale: options.scale, viewport: options.viewport, maxShortSide: nil)
  }

  private func makeCapture(_ windowId: UInt32, ssrc: UInt32, frame: CGRect, options: Options, bitrate: Int,
                           generation: UUID, audioSsrc: UInt32? = nil) throws -> ScreenCapture {
    let size = captureSize(frame, options: options)
    let announcer = Announcer()
    let alpha = options.alpha && WindowAlpha.fits(size.width, size.height) ? WindowAlphaEncoder() : nil
    var split: (@Sendable (CVPixelBuffer, CVPixelBuffer, Double) -> Bool)?
    if let alpha { split = { alpha.split($0, into: $1, captureUs: $2) } }
    let codec = options.codec
    var onAudio: (@Sendable (Data, Int64) -> Void)?
    if let audioSsrc {
      onAudio = { [session] packet, captureUs in _ = session.sendAudioStream(ssrc: audioSsrc, packet, captureUs: captureUs) }
    }
    return try ScreenCapture(
      target: .window(windowId), width: size.width, height: size.height, codec: codec, bitrate: bitrate,
      onFrame: { [session] encoded in
        let mask = alpha?.take(captureUs: encoded.captureUs)
        if announcer.changed(encoded.width, encoded.height, alpha: mask) {
          session.sendControl(.windowStream(.init(windowId: Int(windowId), ssrc: ssrc, codec: codec == .h264 ? .h264 : .hevc,
                                                  width: encoded.width, height: encoded.height, alpha: mask)))
        }
        session.sendStream(ssrc: ssrc, encoded.data, paramSets: encoded.key ? encoded.paramSets : [], captureUs: encoded.captureUs)
      },
      onStopped: { [weak self] _ in
        self?.queue.async { [weak self] in
          guard let self, self.streams[windowId]?.generation == generation else { return }
          self.close(windowId, notify: true)
        }
      },
      onAudio: onAudio, onWindowPixels: split)
  }

  private func reopen(_ stream: Stream) {
    let bitrate = Self.allocate(total: total, windows: windowIds, focused: focused).windows[stream.windowId] ?? total / 4
    let generation = UUID()
    guard let capture = try? makeCapture(stream.windowId, ssrc: stream.ssrc, frame: stream.frame, options: stream.options,
                                         bitrate: bitrate, generation: generation, audioSsrc: stream.audioSsrc)
    else { return }
    let old = stream.capture
    stream.generation = generation
    stream.capture = capture
    stream.resizing = false
    old.close()
  }

  /// Keep a single encoder feeding this SSRC. A stream may be resized again while
  /// ScreenCaptureKit is applying a change, or replaced when it inherits app audio.
  private func resizeCapture(_ stream: Stream) {
    guard !stream.resizing else { return }
    stream.resizing = true
    let id = stream.windowId, capture = stream.capture, requested = stream.frame.size
    capture.resizeWindow(captureSize(stream.frame, options: stream.options)) { [weak self] success in
      self?.queue.async { [weak self] in
        guard let self, let current = self.streams[id], current.capture === capture else { return }
        current.resizing = false
        if requested != current.frame.size {
          self.resizeCapture(current)
        } else if !success {
          self.reopen(current)
        }
      }
    }
  }

  private func sendFrame(_ stream: Stream, _ seen: CGRect) {
    let buttons = stream.buttons.map { WindowFrame(x: $0.minX, y: $0.minY, width: $0.width, height: $0.height) }
    session.sendControl(.windowFrame(.init(windowId: Int(stream.windowId),
                                           frame: .init(x: seen.minX, y: seen.minY, width: seen.width, height: seen.height),
                                           buttons: buttons,
                                           badge: buttons == nil ? nil : stream.badge.map { WindowFrame(x: $0.minX, y: $0.minY, width: $0.width, height: $0.height) },
                                           buttonsBackground: buttons == nil ? nil : stream.buttonsBackground,
                                           cornerRadius: stream.cornerRadius)))
  }

  /// Looks up where the window's buttons are and the colour around them, and tells the viewer once
  /// they moved; `reported` is the frame the viewer knows.
  private func findButtons(_ windowId: UInt32, reported: CGRect) {
    guard parents[windowId] == nil, let stream = streams[windowId] else { return }
    var frame = CGRect.zero
    guard LHWindows.frameOfWindow(windowId, frame: &frame, title: nil) else { return }
    // A fresh custom placement wins after a resize. Only the system's capture
    // default (or a transient AX miss) needs the last known app placement.
    let now = TitleBarButtons.find(windowId: windowId, frame: frame)
    let remembered = stream.buttons ?? TitleBarButtons.remembered(stream.bundleId)
    let buttons = TitleBarButtons.choose(read: now, remembered: remembered) ?? stream.buttons
    guard buttons != stream.buttons || now != stream.badge else { return }
    if buttons != stream.buttons { TitleBarButtons.remember(buttons, for: stream.bundleId) }
    stream.buttons = buttons
    stream.badge = now
    // Where they are goes out now; the colour around them follows once it is sampled.
    sendFrame(stream, reported)
    TitleBarButtons.log.info("window \(windowId) buttons \(String(describing: buttons), privacy: .public) badge \(String(describing: now), privacy: .public)")
    guard let buttons else { return }
    let rect = TitleBarButtons.sampleRect(buttons: now ?? buttons, windowWidth: frame.width)
    TitleBarButtons.sampleColor(windowId: windowId, rect: rect) { [weak self] color in
      self?.queue.async {
        guard let self, let stream = self.streams[windowId], stream.buttons == buttons, stream.badge == now else { return }
        stream.buttonsBackground = color
        self.sendFrame(stream, self.placement.reported(windowId, stream.frame))
      }
    }
  }

  /// Reads how round the window's corners are once, and tells the viewer.
  private func measureCorners(_ windowId: UInt32) {
    TitleBarButtons.measureCornerRadius(windowId: windowId) { [weak self] radius in
      self?.queue.async {
        guard let self, let radius, let stream = self.streams[windowId] else { return }
        stream.cornerRadius = (radius * 2).rounded() / 2
        self.sendFrame(stream, self.placement.reported(windowId, stream.frame))
      }
    }
  }

  private func startWatching() {
    guard timer == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + Self.watchInterval, repeating: Self.watchInterval)
    timer.setEventHandler { [weak self] in self?.watch() }
    self.timer = timer
    timer.resume()
  }

  /// Watch ticks between looks at where the buttons are: an app can lay its title bar out again at
  /// any time (Electron does on a new tab), and the badge goes with it.
  static let buttonsEvery = 20
  private var ticks = 0

  private func watch() {
    if !parents.isEmpty { tracker.check() }
    ticks += 1
    if ticks % Self.buttonsEvery == 0 {
      for stream in Array(streams.values) { findButtons(stream.windowId, reported: placement.reported(stream.windowId, stream.frame)) }
    }
    for stream in Array(streams.values) {
      guard streams[stream.windowId] === stream else { continue }
      var frame = CGRect.zero
      guard LHWindows.frameOfWindow(stream.windowId, frame: &frame, title: nil) else {
        close(stream.windowId, notify: true)
        continue
      }
      update(stream, frame: frame)
    }
  }

  private func update(_ stream: Stream, frame: CGRect) {
    guard frame != stream.frame, !frame.isEmpty else { return }
    let resized = frame.size != stream.frame.size
    stream.frame = frame
    let seen = placement.reported(stream.windowId, frame)
    sendFrame(stream, seen)
    if resized {
      resizeCapture(stream)
      findButtons(stream.windowId, reported: seen)
    }
  }
}
