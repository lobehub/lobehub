import AppKit
import StreamProtocol

/// The cards over the picture (the Electron viewer's stage): why it ended and what to do, approval
/// and permission guides.
extension RemoteWindow {
  func showEnded(_ reason: String?) {
    if reason == "consent_denied" { showDenied(); return }
    let sessionId = link.sessionId
    Self.log.notice("ended: \(reason ?? "unknown", privacy: .public), session \(sessionId ?? "-", privacy: .public), device \(self.deviceId, privacy: .public)")
    var actions: [StageOverlay.Action] = []
    if reason == "local_network_denied" {
      actions.append(.init(title: T("streaming.localNetwork.openSettings"), primary: true) {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")!)
      })
    }
    if reason == "identity_changed" { actions.append(retrustAction()) }
    // A way back that does not mean closing the window: Screen Share's Reconnect.
    if Reopen.offersReconnect(after: reason), reason != "identity_changed" {
      actions.append(.init(title: T("streaming.ended.reconnect"), primary: true) { [weak self] in self?.openAgain() })
    }
    let closePrimary = actions.isEmpty
    let details = Self.endedDetails(reason, sessionId: sessionId, deviceId: deviceId, name: window.title, at: Date())
    actions.append(.init(title: T("streaming.ended.copyDetails")) {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(details, forType: .string)
    })
    actions.append(.init(title: T("streaming.ended.close"), primary: closePrimary) { [weak self] in self?.window.performClose(nil) })
    let card = Self.endedCard(reason, sessionId: sessionId, name: window.title)
    stage.show(.card(title: card.title, detail: card.detail, steps: card.steps, actions: actions, code: card.code))
  }

  func showDenied() {
    stage.show(.card(title: T("streaming.access.denied.title", ["name": window.title]), detail: T("streaming.access.denied.desc"), steps: [],
                     actions: [.init(title: T("streaming.access.denied.retry"), primary: true) { [weak self] in self?.openAgain() }]))
  }

  func showError(_ error: ControlMessage.ErrorMessage) {
    if bar.windowsHost && (error.code == "source_unavailable" || error.code == "source_stopped") {
      showWindowsCaptureRetry()
      return
    }
    switch error.code {
    case "screen_recording_denied":
      stage.show(.card(title: T("streaming.access.screenRecording.title", ["name": window.title]), detail: nil,
                       steps: [T("streaming.access.screenRecording.stepFind"), T("streaming.access.screenRecording.stepAllow"),
                               T("streaming.access.screenRecording.stepRetry")],
                       actions: [.init(title: T("streaming.access.retry"), primary: true) { [weak self] in
                         guard let self else { return }
                         self.setStatus(T("streaming.status.waitingPicture"))
                         self.send(["type": "select", "source": Self.json(self.showing)])
                       }]))
    case "consent_denied": showDenied()
    default:
      let text = Self.errorText(error)
      // Over a picture it is a passing note; without one it is what the window shows.
      if stage.isHidden { showToast(text) } else { stage.show(.card(title: text, detail: nil, steps: [], actions: [], code: T("streaming.ended.code") + " " + error.code)) }
    }
  }

  /// LobeHub's words for why a session ended, any language it ships.
  static func endReason(_ reason: String?, name: String, t: (String, [String: String]) -> String = T) -> String {
    let key = "streaming.ended.\(reason ?? "unknown")"
    let text = t(key, ["name": name])
    return text == key ? t("streaming.ended.unknown", [:]) : text
  }

  /// What the card says when a session ended.
  struct EndedCard: Equatable {
    var title: String
    var detail: String?
    var steps: [String]
    /// The code as it came and the start of the session's id: what the helper's log
    /// (~/Library/Logs/LobeHub/stream-helper.log) and the other computer's log name it by.
    var code: String
  }

  /// The ends the Mac's own helper and this viewer report (StreamHelper, ViewerLinkClient); the
  /// rest come from the gateway and the other computer. All are worded in streaming.ended.*.
  static let endsTheMacReports = [
    "app_gone", "app_quit", "connect_timeout", "connection_failed", "connection_lost", "disconnected_on_host",
    "helper_gone", "host_restarting", "identity_changed", "identity_invalid", "local_network_denied", "peer_closed",
    "peer_local_network_denied", "publisher_failed", "replaced", "viewer_closed", "viewer_failed",
  ]

  static func endedCard(_ reason: String?, sessionId: String?, name: String,
                        t: (String, [String: String]) -> String = T) -> EndedCard {
    let code = ([t("streaming.ended.code", [:]) + " " + (reason ?? "unknown")] + [sessionId.map { String($0.prefix(8)) }].compactMap { $0 })
      .joined(separator: " · ")
    // A PC that has not turned remote control on: how to, as the device list's guide says it.
    if reason == "remote_control_off" {
      return EndedCard(title: t("streaming.remoteControlGuide.title", ["name": name]), detail: t("streaming.remoteControlGuide.outro", [:]),
                       steps: (1...3).map { t("streaming.remoteControlGuide.step\($0)", [:]) }, code: code)
    }
    return EndedCard(title: t("streaming.ended.title", [:]), detail: endReason(reason, name: name, t: t), steps: [], code: code)
  }

  /// Copy Details: enough to find the session in both computers' logs.
  static func endedDetails(_ reason: String?, sessionId: String?, deviceId: String, name: String, at: Date) -> String {
    let time = ISO8601DateFormatter().string(from: at)
    return [
      "LobeHub remote view ended", "reason: \(reason ?? "unknown")", "session: \(sessionId ?? "-")",
      "computer: \(name) (\(deviceId))", "at: \(time)",
    ].joined(separator: "\n")
  }

  static func errorText(_ error: ControlMessage.ErrorMessage) -> String {
    let key = "streaming.error.\(error.code)"
    let text = T(key)
    return text == key ? error.message : text
  }
}
