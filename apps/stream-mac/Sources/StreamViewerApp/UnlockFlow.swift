import StreamProtocol

/// What the viewer does when the Mac it shows locks, as the web viewer (useScreenUnlock.ts): try the
/// password saved in Vault once per lock, else ask; a typed one that unlocked is saved when the person
/// chose to remember it. A saved one that no longer unlocks is never tried again for that lock.
struct UnlockFlow: Equatable {
  enum Ask: Equatable {
    case first
    /// The typed password did not unlock it.
    case again
    /// The saved password no longer unlocks it.
    case stale
  }

  enum Action: Equatable {
    case none
    case readVault
    case type(String)
    case ask(Ask)
    case save(String)
    case unlocked
    case notAllowed
  }

  private enum Attempt: Equatable {
    case vault
    case typed(password: String, remember: Bool)
  }

  private var vaultTried = false
  private var attempt: Attempt?

  /// The Mac locked (or the viewer just heard it is).
  mutating func locked() -> Action {
    guard !vaultTried else { return .ask(.first) }
    vaultTried = true
    return .readVault
  }

  /// Unlocked, from here or at that Mac: the next lock tries the Vault again.
  mutating func unlockedThere() {
    vaultTried = false
    attempt = nil
  }

  /// The Vault's answer: its password, or nil (none saved, or it could not be read).
  mutating func vaultAnswered(_ password: String?) -> Action {
    guard let password else { return .ask(.first) }
    attempt = .vault
    return .type(password)
  }

  /// The person typed `password` and asked to unlock.
  mutating func typed(_ password: String, remember: Bool) -> Action {
    attempt = .typed(password: password, remember: remember)
    return .type(password)
  }

  mutating func result(_ outcome: ControlMessage.UnlockResult.Outcome) -> Action {
    let tried = attempt
    attempt = nil
    switch outcome {
    case .notAllowed: return .notAllowed
    case .stillLocked: return tried == .vault ? .ask(.stale) : .ask(.again)
    case .unlocked:
      if case let .typed(password, true) = tried { return .save(password) }
      return .unlocked
    }
  }
}
