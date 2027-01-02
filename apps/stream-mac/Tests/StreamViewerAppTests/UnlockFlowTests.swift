import StreamProtocol
import Testing
@testable import StreamViewerApp

// useScreenUnlock.ts: the saved password is tried once per lock; a typed one that unlocked is saved
// only when the person chose to remember it.

@Test func aLockTriesTheSavedPasswordOnceThenAsks() {
  var flow = UnlockFlow()
  #expect(flow.locked() == .readVault)
  #expect(flow.vaultAnswered("hunter2") == .type("hunter2"))
  #expect(flow.result(.stillLocked) == .ask(.stale))
  // The same lock heard again does not try the stale password a second time.
  #expect(flow.locked() == .ask(.first))
}

@Test func nothingSavedAsksAtOnce() {
  var flow = UnlockFlow()
  #expect(flow.locked() == .readVault)
  #expect(flow.vaultAnswered(nil) == .ask(.first))
}

@Test func aTypedPasswordIsSavedOnlyWhenRememberedAndItUnlocked() {
  var flow = UnlockFlow()
  _ = flow.locked()
  _ = flow.vaultAnswered(nil)
  #expect(flow.typed("wrong", remember: true) == .type("wrong"))
  #expect(flow.result(.stillLocked) == .ask(.again))
  #expect(flow.typed("right", remember: true) == .type("right"))
  #expect(flow.result(.unlocked) == .save("right"))

  var forget = UnlockFlow()
  _ = forget.locked()
  _ = forget.typed("right", remember: false)
  #expect(forget.result(.unlocked) == .unlocked)
}

@Test func theNextLockTriesTheVaultAgainAfterAnUnlock() {
  var flow = UnlockFlow()
  _ = flow.locked()
  _ = flow.vaultAnswered("hunter2")
  #expect(flow.result(.unlocked) == .unlocked)
  flow.unlockedThere()
  #expect(flow.locked() == .readVault)
}

@Test func aMacThatRefusesSaysSoWhicheverPasswordWasSent() {
  var flow = UnlockFlow()
  _ = flow.locked()
  _ = flow.vaultAnswered("hunter2")
  #expect(flow.result(.notAllowed) == .notAllowed)
}
