import Foundation
import MacMediaFacade
import StreamProtocol

/// Simulators (and phones) beside the desktop: listed in the sources, booted when selected, streamed
/// at their own size with their own input, clipboard and sound (host/sources, publisherController.ts).
/// A Simulator is this Mac's own toy: it needs no desktop consent and no Screen Recording.
extension DesktopPublisher {
  /// The sources, once the Simulators are listed (simctl takes a moment, off the control queue).
  func sendSources() {
    Task.detached { [weak self] in
      var simulators: [SimulatorEntry] = []
      var reason: String?
      do { simulators = try Simulators.list() } catch { reason = "Xcode's Simulator is not available on the streamed Mac." }
      self?.queue.async {
        guard let self, !self.closed else { return }
        var sources = ControlMessage.Sources(display: .init(available: true), simulators: simulators,
                                             simulatorsUnavailableReason: reason)
        sources.windows = true
        self.session.sendControl(.sources(sources))
      }
    }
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
    session.useCodec(codec)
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
