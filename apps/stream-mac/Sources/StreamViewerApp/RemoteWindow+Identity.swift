import AppKit

/// What the viewer shows of the other Mac's device identity, as the Electron viewer does: a note
/// when it cannot prove who it is (an older LobeHub), the six digits while the person there
/// compares them, and a way to trust it again when its key changed.
extension RemoteWindow {
  func identityChanged(_ state: String, _ pairingCode: String?) {
    peerIdentity = (state, pairingCode)
    if state == "unsigned", !unverifiedNoticeShown {
      unverifiedNoticeShown = true
      showToast(T("streaming.identity.unverified") + " · " + T("streaming.identity.unverifiedDesc", ["name": window.title]),
                hideAfter: 10)
    }
  }

  /// The person at the other Mac is comparing the six digits with this screen.
  func showCompareCode() {
    guard let code = peerIdentity?.pairingCode else { return }
    let card = Self.compareCard(code: code, name: window.title)
    stage.show(.card(title: card.title, detail: T("streaming.access.consent.expires"), steps: card.steps, actions: [], digits: card.code))
  }

  /// The ended card's action when the Mac signs with another key than this device remembers.
  func retrustAction() -> StageOverlay.Action {
    .init(title: T("streaming.identity.retrust"), primary: true) { [weak self] in self?.openAgain(retrust: true) }
  }

  struct CompareCard: Equatable {
    var title: String
    var steps: [String]
    var code: String
  }

  static func compareCard(code: String, name: String, t: (String, [String: String]) -> String = T) -> CompareCard {
    CompareCard(title: t("streaming.access.consent.compareTitle", ["name": name]),
                steps: [t("streaming.access.consent.stepCompare", ["name": name])], code: groupedCode(code))
  }

  /// Six digits as two groups of three, the way they are read aloud.
  static func groupedCode(_ code: String) -> String {
    code.count == 6 ? "\(code.prefix(3)) \(code.suffix(3))" : code
  }
}
