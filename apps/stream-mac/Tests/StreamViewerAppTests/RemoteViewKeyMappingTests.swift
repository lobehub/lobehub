import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

/// A modifier press as AppKit hands it to the view.
private func flags(_ keyCode: CGKeyCode, _ mask: CGEventFlags) -> NSEvent {
  let event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true)!
  event.type = .flagsChanged
  event.flags = mask
  return NSEvent(cgEvent: event)!
}

@MainActor
private func key(_ type: NSEvent.EventType, _ keyCode: UInt16, _ flags: NSEvent.ModifierFlags) -> NSEvent {
  NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0, context: nil,
                   characters: "c", charactersIgnoringModifiers: "c", isARepeat: false, keyCode: keyCode)!
}

@MainActor
private func viewToAPc(_ mode: ModifierMode = .translate) -> (RemoteView, () -> [String]) {
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 100, height: 100))
  var sent: [String] = []
  view.onInput = { if case let .key(key) = $0 { sent.append("\(key.code) \(key.phase.rawValue)") } }
  view.setKeyMapping(route: .macToPc, mode: mode)
  return (view, { sent })
}

@MainActor
@Test func commandCOnTheViewIsCtrlCOnAPc() {
  let (view, sent) = viewToAPc()
  view.flagsChanged(with: flags(55, .maskCommand))
  view.keyDown(with: key(.keyDown, 8, .command))
  view.keyUp(with: key(.keyUp, 8, .command))
  view.flagsChanged(with: flags(55, []))
  #expect(sent() == ["ControlRight down", "KeyC down", "KeyC up", "ControlRight up"])
}

@MainActor
@Test func commandIsTheWindowsKeyOnceChosen() {
  let (view, sent) = viewToAPc(.keep)
  view.flagsChanged(with: flags(55, .maskCommand))
  view.keyDown(with: key(.keyDown, 8, .command))
  #expect(sent() == ["MetaLeft down", "KeyC down"])
}

@MainActor
@Test func theCtrlCommandHoldsIsLetGoWhenTheChoiceChanges() {
  let (view, sent) = viewToAPc()
  view.flagsChanged(with: flags(55, .maskCommand))
  view.keyDown(with: key(.keyDown, 8, .command))
  view.setKeyMapping(route: .macToPc, mode: .keep)
  #expect(sent() == ["ControlRight down", "KeyC down", "ControlRight up"])
}

/// macOS reports Caps Lock as one flagsChanged when it turns on and one when it turns off.
@MainActor
@Test func capsLockOnTheMacPressesItOnThePcEachTimeItChanges() {
  let (view, sent) = viewToAPc()
  view.flagsChanged(with: flags(57, .maskAlphaShift))
  view.flagsChanged(with: flags(57, []))
  #expect(sent() == ["CapsLock down", "CapsLock up", "CapsLock down", "CapsLock up"])
  // Leaving the window lets go of what is held; the PC's lock stays as the Mac's is.
  view.releaseKeys()
  #expect(sent().count == 4)
}

/// Windows repeats a held key only when told again: a held Backspace deletes once without them.
@MainActor
@Test func aHeldKeyRepeatsOnAPc() {
  let (view, sent) = viewToAPc()
  let repeatDown = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
                                    characters: "", charactersIgnoringModifiers: "", isARepeat: true, keyCode: 51)!
  view.keyDown(with: key(.keyDown, 51, []))
  view.keyDown(with: repeatDown)
  view.keyDown(with: repeatDown)
  view.keyUp(with: key(.keyUp, 51, []))
  #expect(sent() == ["Backspace down", "Backspace down", "Backspace down", "Backspace up"])
}

/// The helper hands a caught repeat over unflagged (AppKit drops flagged ones) with its own mark.
@MainActor
@Test func aRepeatTheHelperHandsOverCountsAsARepeat() {
  let (view, sent) = viewToAPc()
  let caught = CGEvent(keyboardEventSource: nil, virtualKey: 51, keyDown: true)!
  caught.setIntegerValueField(.eventSourceUserData, value: RepostedKey.repeatMark)
  view.keyDown(with: key(.keyDown, 51, []))
  view.forwardsRepeats = false
  view.keyDown(with: NSEvent(cgEvent: caught)!)
  view.forwardsRepeats = true
  view.keyDown(with: NSEvent(cgEvent: caught)!)
  #expect(sent() == ["Backspace down", "Backspace down"])
}

@MainActor
@Test func aMacPublisherGetsTheKeysAsTheyAre() {
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 100, height: 100))
  var sent: [String] = []
  view.onInput = { if case let .key(key) = $0 { sent.append("\(key.code) \(key.phase.rawValue)") } }
  view.flagsChanged(with: flags(55, .maskCommand))
  view.keyDown(with: key(.keyDown, 8, .command))
  view.flagsChanged(with: flags(57, .maskAlphaShift))
  #expect(sent == ["MetaLeft down", "KeyC down", "CapsLock down"])
}

private func pcState(_ route: KeyRoute, connection: ViewerToolbarState.Connection = .connected) -> ViewerToolbarState {
  var state = ViewerToolbarState()
  state.source = .display
  state.connection = connection
  state.clipboardSync = false
  state.sources = .init(quality: true, scale: false, files: false, windows: false)
  state.keyRoute = route
  return state
}

@Test func theToolbarOffersTheKeyboardOnlyBetweenAMacAndAPc() {
  #expect(pcState(.macToPc).items.map(\.action) == [.fit, .sound, .clipboard, .keyboard, .quality, .stats])
  #expect(!pcState(.same).items.map(\.action).contains(.keyboard))
  #expect(!pcState(.macToPc, connection: .ended).items.map(\.action).contains(.keyboard))
}
