import Foundation
import MacMediaFacade
import StreamProtocol

/// Simulators (and phones) beside the desktop: listed in the sources, booted when selected, streamed
/// at their own size with their own input, clipboard and sound (host/sources, publisherController.ts).
/// A Simulator is this Mac's own toy: it needs no desktop consent and no Screen Recording.
extension DesktopPublisher {
  /// The sources, once the Simulators (and, for a viewer that asks, the phones) are listed: simctl
  /// and adb take a moment, off the control queue.
  func sendSources() {
    let phones = hello?.android == true
    Task.detached { [weak self] in
      var simulators: [SimulatorEntry] = []
      var reason: String?
      do { simulators = try Simulators.list() } catch { reason = "Xcode's Simulator is not available on the streamed Mac." }
      let android = phones ? Self.listPhones() : nil
      self?.queue.async {
        guard let self, !self.closed else { return }
        var sources = ControlMessage.Sources(display: .init(available: true), simulators: simulators,
                                             simulatorsUnavailableReason: reason)
        sources.windows = true
        sources.dragOut = true
        if self.options.showDock != nil { sources.dock = true }
        if let android {
          sources.android = android.phones
          sources.androidUnavailableReason = android.reason
          self.sentPhones = android.phones
          self.watchPhones()
        }
        self.session.sendControl(.sources(sources))
      }
    }
  }

  static func listPhones() -> (phones: [AndroidEntry], reason: String?) {
    guard let adb = Adb.find() else {
      return ([], "adb was not found on the streamed computer. Install Android Platform Tools there.")
    }
    return ((try? Adb.devices(adb)) ?? [], nil)
  }

  /// Every 2 s: a phone plugged in or out sends the sources again.
  func watchPhones() {
    guard phoneWatch == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: .global())
    timer.schedule(deadline: .now() + 2, repeating: 2)
    timer.setEventHandler { [weak self] in
      let phones = Self.listPhones().phones
      self?.queue.async {
        guard let self, !self.closed, phones != self.sentPhones else { return }
        self.sendSources()
      }
    }
    phoneWatch = timer
    timer.resume()
  }

  /// Pushes scrcpy's server and starts the phone's stream off the control queue (seconds), then makes
  /// it current unless a newer selection came meanwhile.
  func selectAndroid(_ serial: String, generation current: Int) {
    let bitrate = AimdController(Bitrate.profile(.simulator, link: session.link)).current
    let source = StreamSource.android(serial: serial)
    let selected = SelectedOnce(session: session, codec: .h264, source: source)
    // The phone's first frames must not be dropped: H.264 from now, and back if it does not start.
    let previous = codecInUse
    useCodec(.h264)
    Task.detached { [weak self, session] in
      guard let self else { return }
      let failed = { (code: String, message: String) in
        self.queue.async {
          if current == self.generation, let previous { self.useCodec(previous) }
          self.sendError(code, message)
        }
      }
      guard let adb = Adb.find() else {
        failed("adb_missing", "adb was not found on the streamed computer. Install Android Platform Tools there.")
        return
      }
      let stream: AndroidStream
      let model: String
      do {
        let jar = try ScrcpyServer.ensure()
        model = ((try? Adb.devices(adb)) ?? []).first { $0.serial == serial }?.model ?? serial
        stream = try AndroidStream(adb: adb, serial: serial, serverJar: jar, bitRate: bitrate, onFrame: { frame in
          selected.announce(width: frame.width, height: frame.height)
          _ = session.sendVideo(frame.data, codec: .h264, paramSets: frame.paramSets, captureUs: frame.captureUs)
        }, onStopped: { [weak self] message in self?.queue.async { self?.captureStopped(source, message) } })
      } catch {
        failed("source_unavailable", "\(error)")
        return
      }
      self.queue.async {
        guard !self.closed, current == self.generation else { stream.close(); return }
        self.link = session.link
        self.aimd = AimdController(Bitrate.profile(.simulator, link: self.link))
        self.phoneNames[serial] = model
        var active = Active(source: source, capture: stream, input: nil, watcher: nil)
        active.device = stream
        active.clipboard = AndroidClipboard(stream: stream)
        self.activate(active)
      }
    }
  }

  /// Runs `then` once the person at this Mac allowed the viewer this Mac's Simulators, asked once per
  /// session apart from the desktop; a viewer allowed the desktop sees them anyway. A newer selection
  /// made meanwhile (`generation`) cancels it.
  func withSimulatorConsent(generation current: Int, then: @escaping @Sendable () -> Void) {
    guard let ask = options.requestSimulatorConsent, !desktopAllowed, !simulatorsAllowed else { return then() }
    session.sendControl(.consent(.init(state: .pending)))
    let viewerName = hello?.viewerName ?? ""
    let showCode: @Sendable () -> Void = { [weak self] in
      self?.queue.async {
        guard let self, !self.closed else { return }
        self.session.sendControl(.consent(.init(state: .confirmCode)))
      }
    }
    consentAsks.append(Task {
      let granted = await ask(viewerName, showCode)
      self.queue.async {
        guard !self.closed else { return }
        self.session.sendControl(.consent(.init(state: granted ? .granted : .denied)))
        self.simulatorsAllowed = granted
        guard current == self.generation else { return }
        if granted {
          then()
        } else {
          self.sendError("consent_denied", "The person at the streamed Mac did not allow this.")
        }
      }
    })
  }

  /// Boots it first when it is not running, telling the viewer; a newer selection made meanwhile wins.
  func selectSimulator(_ udid: String, generation current: Int) {
    Task.detached { [weak self] in
      let entry = (try? Simulators.list())?.first { $0.udid == udid }
      guard let self else { return }
      guard let entry else {
        self.queue.async { self.sendError("source_unavailable", "That Simulator is not on the streamed Mac.") }
        return
      }
      if entry.state != .booted {
        self.session.sendControl(.bootProgress(.init(state: .booting, udid: udid)))
        do {
          try Simulators.boot(udid)
          self.session.sendControl(.bootProgress(.init(state: .booted, udid: udid)))
        } catch {
          self.session.sendControl(.bootProgress(.init(state: .failed, udid: udid)))
          self.queue.async { self.sendError("boot_failed", "\(error)") }
          return
        }
      }
      self.queue.async {
        guard !self.closed, current == self.generation else { return }
        self.simulatorNames[udid] = entry.name
        self.openNow(.simulator(udid: udid))
      }
    }
  }

  func openSimulator(_ udid: String) throws -> Active {
    let codec: VideoCodec = hello?.decoders.hevc == true ? .h265 : .h264
    useCodec(codec)
    link = session.link
    aimd = AimdController(Bitrate.profile(.simulator, link: link))
    let developerDir = Simulators.developerDir()
    let input = try? SimulatorInput(udid: udid, developerDir: developerDir) { [weak self] message in
      self?.queue.async { self?.sendError("input_unavailable", message) }
    }
    let source = StreamSource.simulator(udid: udid)
    let selected = SelectedOnce(session: session, codec: codec, source: source)
    let capture: ScreenCapture
    do {
      capture = try ScreenCapture(
        target: .simulator(udid: udid, developerDir: developerDir), width: 0, height: 0, codec: codec, bitrate: aimd.current,
        onFrame: { [session] frame in
          selected.announce(width: frame.width, height: frame.height)
          session.sendVideo(frame.data, codec: codec, paramSets: frame.key ? frame.paramSets : [], captureUs: frame.captureUs)
        },
        onStopped: { [weak self] message in self?.queue.async { self?.captureStopped(source, message) } },
        onPanel: { screenId, sideways in input?.show(.init(screenId: screenId, sideways: sideways)) })
    } catch {
      input?.close()
      throw error
    }
    Task.detached { [session] in
      guard let body = try? DeviceBodies.read(udid: udid) else { return }
      session.sendControl(.deviceBody(.init(body: body, udid: udid)))
    }
    var active = Active(source: source, capture: capture, input: nil, watcher: nil)
    active.device = input
    active.clipboard = SimulatorClipboard(udid: udid)
    return active
  }

  /// A Simulator's sound is its own process tree's, tapped while the viewer wants it.
  func applySimulatorAudio(_ udid: String, enabled: Bool) {
    active?.tap?.close()
    active?.tap = nil
    guard enabled, let pid = Simulators.rootPid(udid) else { return }
    active?.tap = try? LHAudioTap(rootPid: pid, onPacket: { [session] packet, captureUs in
      session.sendAudio(packet, captureUs: Int64(captureUs))
    }, onEvent: { _ in })
  }
}
