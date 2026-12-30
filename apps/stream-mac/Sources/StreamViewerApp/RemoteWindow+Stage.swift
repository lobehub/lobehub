import AppKit
import StreamProtocol

/// The cards over the picture (the Electron viewer's stage): why it ended and what to do, approval
/// and permission guides.
extension RemoteWindow {
  func showEnded(_ reason: String?) {
    if reason == "consent_denied" { showDenied(); return }
    var actions: [StageOverlay.Action] = []
    if reason == "local_network_denied" {
      actions.append(.init(title: T("streaming.localNetwork.openSettings"), primary: true) {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")!)
      })
    }
    actions.append(.init(title: T("streaming.ended.close"), primary: actions.isEmpty) { [weak self] in self?.window.performClose(nil) })
    stage.show(.card(title: T("streaming.ended.title"), detail: Self.endReason(reason, name: window.title), steps: [], actions: actions))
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
      if stage.isHidden { showToast(text) } else { stage.show(.card(title: text, detail: nil, steps: [], actions: [])) }
    }
  }

  /// LobeHub's words for why a session ended, any language it ships.
  static func endReason(_ reason: String?, name: String) -> String {
    let key = "streaming.ended.\(reason ?? "unknown")"
    let text = T(key, ["name": name])
    return text == key ? T("streaming.ended.unknown") : text
  }

  static func errorText(_ error: ControlMessage.ErrorMessage) -> String {
    let key = "streaming.error.\(error.code)"
    let text = T(key)
    return text == key ? error.message : text
  }
}
