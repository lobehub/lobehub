import Foundation
import StreamProtocol
import Testing
@testable import StreamViewerApp

/// The same cases as the Electron viewer's keyMapping.test.ts: both viewers map keys alike.
private func run(_ route: KeyRoute, _ mode: ModifierMode, _ keys: [(String, PressPhase, Bool?)]) -> [String] {
  var mapper = KeyMapper(route: route, mode: mode)
  return keys.flatMap { mapper.map($0.0, $0.1, capsLock: $0.2) }.map { "\($0.code):\($0.phase.rawValue)" }
}

private func down(_ code: String, caps: Bool? = nil) -> (String, PressPhase, Bool?) { (code, .down, caps) }
private func up(_ code: String, caps: Bool? = nil) -> (String, PressPhase, Bool?) { (code, .up, caps) }

@Test func keysCrossUnchangedBetweenComputersOfTheSameKind() {
  #expect(KeyRoute(local: .mac, remote: .mac) == .same)
  #expect(KeyRoute(local: .windows, remote: .windows) == .same)
  #expect(KeyRoute(local: .linux, remote: .windows) == .same)
  #expect(KeyRoute(local: .mac, remote: .windows) == .macToPc)
  #expect(KeyRoute(local: .windows, remote: .mac) == .pcToMac)
  #expect(run(.same, .translate, [down("MetaLeft"), down("KeyC"), down("CapsLock", caps: true)])
    == ["MetaLeft:down", "KeyC:down", "CapsLock:down"])
}

@Test func thePublishersPlatformSaysItsKeyboardAndAPublisherWithoutOneIsAMac() {
  #expect(KeyboardKind(publisher: "win32") == .windows)
  #expect(KeyboardKind(publisher: "darwin") == .mac)
  #expect(KeyboardKind(publisher: nil) == .mac)
  #expect(KeyboardKind(publisher: "linux") == .linux)
}

@Test func theMenuOffersWhatCommandSendsToAPcAndCtrlToAMac() {
  #expect(KeyRoute.macToPc.modifierChoices?.heading == "streaming.keyboard.commandSends")
  #expect(KeyRoute.macToPc.modifierChoices?.choices.map(\.mode) == [.translate, .keep])
  #expect(KeyRoute.macToPc.modifierChoices?.choices.map(\.label) == ["streaming.keyboard.commandAsCtrl", "streaming.keyboard.commandAsWindows"])
  #expect(KeyRoute.pcToMac.modifierChoices?.heading == "streaming.keyboard.ctrlSends")
  #expect(KeyRoute.same.modifierChoices == nil)
}

@Test func commandHoldsCtrlOnAPcSoCommandCCopies() {
  #expect(run(.macToPc, .translate, [down("MetaLeft"), down("KeyC"), up("KeyC"), up("MetaLeft")])
    == ["ControlRight:down", "KeyC:down", "KeyC:up", "ControlRight:up"])
  // Control, Option and Shift pass through as Ctrl, Alt and Shift.
  #expect(run(.macToPc, .translate, [down("ControlLeft"), down("AltLeft"), down("ShiftLeft"), down("KeyA")])
    == ["ControlLeft:down", "AltLeft:down", "ShiftLeft:down", "KeyA:down"])
}

@Test func commandTabIsAltTabWithAltHeldUntilCommandIsLetGo() {
  #expect(run(.macToPc, .translate, [down("MetaLeft"), down("Tab"), up("Tab"), down("Tab"), up("Tab"), up("MetaLeft")])
    == ["ControlRight:down", "ControlRight:up", "AltLeft:down", "Tab:down", "Tab:up", "Tab:down", "Tab:up", "AltLeft:up"])
}

@Test func commandSpaceTapsTheWindowsKeyOnceHoweverLongSpaceRepeats() {
  #expect(run(.macToPc, .translate, [down("MetaLeft"), down("Space"), down("Space"), up("Space"), up("MetaLeft")])
    == ["ControlRight:down", "ControlRight:up", "MetaLeft:down", "MetaLeft:up"])
  // A shortcut typed after it while ⌘ is still down holds Ctrl again.
  #expect(run(.macToPc, .translate, [down("MetaLeft"), down("Space"), up("Space"), down("KeyV"), up("MetaLeft")])
    == ["ControlRight:down", "ControlRight:up", "MetaLeft:down", "MetaLeft:up", "ControlRight:down", "KeyV:down", "ControlRight:up"])
}

@Test func ctrlIsLetGoOnlyWithTheLastCommandKeyOrWhenTheMappingIsReplaced() {
  #expect(run(.macToPc, .translate, [down("MetaLeft"), down("MetaRight"), up("MetaLeft"), up("MetaRight")])
    == ["ControlRight:down", "ControlRight:up"])
  var mapper = KeyMapper(route: .macToPc, mode: .translate)
  _ = mapper.map("MetaLeft", .down)
  #expect(mapper.release() == [KeyPress(code: "ControlRight", phase: .up)])
  #expect(mapper.release().isEmpty)
}

@Test func commandCanBeTheWindowsKeyInstead() {
  #expect(run(.macToPc, .keep, [down("MetaLeft"), down("Tab"), up("Tab"), down("Space"), up("MetaLeft")])
    == ["MetaLeft:down", "Tab:down", "Tab:up", "Space:down", "MetaLeft:up"])
}

@Test func thePcsCapsLockFollowsTheMacs() {
  // A Mac says on (key down) and off (key up); Windows toggles on every whole press.
  for mode in [ModifierMode.translate, .keep] {
    #expect(run(.macToPc, mode, [down("CapsLock", caps: true), up("CapsLock", caps: false)])
      == ["CapsLock:down", "CapsLock:up", "CapsLock:down", "CapsLock:up"])
  }
  // Turned on while the viewer was away: the next key brings the PC along.
  #expect(run(.macToPc, .translate, [down("KeyA", caps: true), up("KeyA", caps: true)])
    == ["CapsLock:down", "CapsLock:up", "KeyA:down", "KeyA:up"])
  // A release that does not say the state (focus left) changes nothing.
  #expect(run(.macToPc, .translate, [down("CapsLock", caps: true), up("CapsLock")]) == ["CapsLock:down", "CapsLock:up"])
  var mapper = KeyMapper(route: .macToPc, mode: .translate)
  #expect(mapper.syncCapsLock(true).count == 2)
  #expect(mapper.syncCapsLock(true).isEmpty)
}

@Test func aPcsCtrlAndWindowsKeySwapOnAMac() {
  #expect(run(.pcToMac, .translate, [down("ControlLeft"), down("KeyC"), up("ControlLeft"), down("MetaLeft"), down("ControlRight")])
    == ["MetaLeft:down", "KeyC:down", "MetaLeft:up", "ControlLeft:down", "MetaRight:down"])
  #expect(run(.pcToMac, .keep, [down("ControlLeft"), down("MetaLeft")]) == ["ControlLeft:down", "MetaLeft:down"])
}

@Test func theChoiceIsKeptForEveryComputerAndOnlyWhenItDiffersFromTheDefault() {
  let defaults = UserDefaults(suiteName: "KeyMapperTests.\(UUID().uuidString)")!
  let preference = ModifierModePreference(defaults: defaults)
  #expect(preference.read() == .translate)
  preference.write(.keep)
  #expect(ModifierModePreference(defaults: defaults).read() == .keep)
  preference.write(.translate)
  #expect(defaults.object(forKey: ModifierModePreference.key) == nil)
  defaults.set("swap", forKey: ModifierModePreference.key)
  #expect(preference.read() == .translate)
}
