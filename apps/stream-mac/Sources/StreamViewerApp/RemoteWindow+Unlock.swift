import AppKit

/// Unlocking the Mac on screen: its login password saved in Vault first (once per lock), else asked
/// for, and saved to Vault after it unlocked when the person left "Remember in Vault" on.
extension RemoteWindow {
  /// How long the helper may take to read the Vault before the password is asked for (an older helper
  /// answers never).
  private static let vaultWait: TimeInterval = 5

  func screenLocked() {
    perform(unlockFlow.locked())
  }

  func screenUnlocked() {
    unlockFlow.unlockedThere()
    vaultRead += 1
    closeUnlockSheet()
  }

  func vaultAnswered(_ password: String?) {
    guard vaultRead > 0 else { return }
    vaultRead = 0
    perform(unlockFlow.vaultAnswered(password))
  }

  func perform(_ action: UnlockFlow.Action) {
    switch action {
    case .none: break
    case .readVault:
      vaultRead += 1
      let read = vaultRead
      showToast(T("streaming.unlock.usingVault"), hideAfter: nil)
      link.readVault()
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.vaultWait) { [weak self] in
        guard let self, self.vaultRead == read else { return }
        self.vaultAnswered(nil)
      }
    case let .type(password): send(["type": "unlock", "password": password])
    case let .ask(reason): askToUnlock(reason)
    case let .save(password):
      showToast(String(localized: "Unlocked."))
      link.saveToVault(name: T("streaming.unlock.vaultName", ["name": window.title]), password: password)
    case .unlocked: showToast(String(localized: "Unlocked."))
    case .notAllowed: showToast(T("streaming.unlock.notAllowed"))
    }
  }

  private func askToUnlock(_ reason: UnlockFlow.Ask) {
    guard !unlockShown else { return }
    unlockShown = true
    let name = window.title
    let alert = NSAlert()
    alert.messageText = T("streaming.unlock.title", ["name": name])
    alert.informativeText = switch reason {
    case .first: T("streaming.unlock.placeholder", ["name": name])
    case .again: T("streaming.unlock.stillLocked")
    case .stale: T("streaming.unlock.vaultStale")
    }
    let field = NSSecureTextField(frame: NSRect(x: 0, y: 30, width: 260, height: 24))
    field.placeholderString = T("streaming.unlock.placeholder", ["name": name])
    let remember = NSButton(checkboxWithTitle: T("streaming.unlock.remember"), target: nil, action: nil)
    remember.state = .on
    remember.frame = NSRect(x: 0, y: 0, width: 260, height: 20)
    let accessory = NSView(frame: NSRect(x: 0, y: 0, width: 260, height: 56))
    accessory.addSubview(field)
    accessory.addSubview(remember)
    alert.accessoryView = accessory
    alert.addButton(withTitle: T("streaming.unlock.submit"))
    alert.addButton(withTitle: String(localized: "Cancel"))
    alert.window.initialFirstResponder = field
    unlockAlert = alert
    alert.beginSheetModal(for: window) { [weak self] response in
      guard let self else { return }
      self.unlockShown = false
      self.unlockAlert = nil
      if response == .alertFirstButtonReturn, !field.stringValue.isEmpty {
        self.perform(self.unlockFlow.typed(field.stringValue, remember: remember.state == .on))
      }
    }
  }

  /// Unlocked at that Mac (or by the password sent from here): the question is answered.
  private func closeUnlockSheet() {
    guard let sheet = unlockAlert?.window, let parent = sheet.sheetParent else { return }
    parent.endSheet(sheet, returnCode: .abort)
  }
}
