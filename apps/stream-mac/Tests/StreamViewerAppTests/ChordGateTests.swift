import AppKit
import Foundation
import StreamProtocol
import Testing
@testable import StreamViewerApp

/// A clock the test moves by hand.
private final class Clock {
  var pending: [(TimeInterval, () -> Void)] = []
  var now: TimeInterval = 0
  func after(_ delay: TimeInterval, _ work: @escaping () -> Void) { pending.append((now + delay, work)) }
  func advance(_ seconds: TimeInterval) {
    now += seconds
    let due = pending.filter { $0.0 <= now }
    pending.removeAll { $0.0 <= now }
    due.forEach { $0.1() }
  }
}

private func gate() -> (ChordGate, Clock, () -> [String], () -> Int) {
  let clock = Clock()
  let gate = ChordGate(after: clock.after)
  var sent: [String] = []
  var chords = 0
  gate.onForward = { code, phase in sent.append("\(code) \(phase == .down ? "down" : "up")") }
  gate.onChord = { chords += 1 }
  return (gate, clock, { sent }, { chords })
}

@Test func optionCommandHeldAloneEntersOutlineModeAndSendsNothing() {
  let (gate, clock, sent, chords) = gate()
  gate.key("AltLeft", .down)
  gate.key("MetaLeft", .down)
  clock.advance(0.31)
  #expect(chords() == 1)
  gate.key("MetaLeft", .up)
  gate.key("AltLeft", .up)
  #expect(sent().isEmpty)
}

@Test func anotherKeyLetsTheHeldModifiersThroughFirst() {
  let (gate, clock, sent, chords) = gate()
  gate.key("AltLeft", .down)
  gate.key("MetaLeft", .down)
  clock.advance(0.1)
  gate.key("KeyX", .down)
  gate.key("KeyX", .up)
  clock.advance(0.5)
  gate.key("MetaLeft", .up)
  gate.key("AltLeft", .up)
  #expect(chords() == 0)
  #expect(sent() == ["AltLeft down", "MetaLeft down", "KeyX down", "KeyX up", "MetaLeft up", "AltLeft up"])
}

@Test func aQuickModifierTapStillReachesTheOtherMac() {
  let (gate, clock, sent, chords) = gate()
  gate.key("MetaLeft", .down)
  clock.advance(0.1)
  gate.key("MetaLeft", .up)
  clock.advance(1)
  #expect(chords() == 0)
  #expect(sent() == ["MetaLeft down", "MetaLeft up"])
}

@Test func commandAloneHeldLongIsNotTheChordAndAShortcutStillWorks() {
  let (gate, clock, sent, chords) = gate()
  gate.key("MetaLeft", .down)
  clock.advance(1)
  gate.key("KeyC", .down)
  gate.key("KeyC", .up)
  gate.key("MetaLeft", .up)
  #expect(chords() == 0)
  #expect(sent() == ["MetaLeft down", "KeyC down", "KeyC up", "MetaLeft up"])
}

@Test func aClickWhileCommandIsHeldGetsCommandFirst() {
  let (gate, clock, sent, chords) = gate()
  gate.key("MetaLeft", .down)
  clock.advance(0.05)
  gate.pointerPressed()
  #expect(sent() == ["MetaLeft down"]) // before the click goes out
  clock.advance(1)
  gate.key("MetaLeft", .up)
  #expect(chords() == 0)
  #expect(sent() == ["MetaLeft down", "MetaLeft up"])
}

/// A modifier press as AppKit hands it to the view.
private func flags(_ keyCode: CGKeyCode, _ mask: CGEventFlags) -> NSEvent {
  let event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true)!
  event.type = .flagsChanged
  event.flags = mask
  return NSEvent(cgEvent: event)!
}

@MainActor @Test func holdingOptionCommandOnTheRemoteViewFiresTheChord() async throws {
  let view = RemoteView(frame: CGRect(x: 0, y: 0, width: 400, height: 300))
  var chords = 0
  var sent: [String] = []
  view.onChord = { chords += 1 }
  view.onInput = { input in sent.append("\(input)") }
  view.flagsChanged(with: flags(58, .maskAlternate))
  view.flagsChanged(with: flags(55, [.maskAlternate, .maskCommand]))
  try await Task.sleep(for: .milliseconds(450))
  #expect(chords == 1)
  view.flagsChanged(with: flags(55, .maskAlternate))
  view.flagsChanged(with: flags(58, []))
  #expect(sent.isEmpty)
}

private func keyA(_ down: Bool) -> NSEvent {
  NSEvent(cgEvent: CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)!)!
}

@MainActor @Test func aCommandLetGoWhileTheViewerWasAwayDoesNotStickOnTheOtherMac() {
  let view = RemoteView(frame: CGRect(x: 0, y: 0, width: 400, height: 300))
  var sent: [String] = []
  view.onInput = { input in sent.append("\(input)") }
  // ⌘ goes down here, ⌘Tab takes the focus away, and ⌘'s key up goes to the other app.
  view.flagsChanged(with: flags(55, .maskCommand))
  view.releaseModifiers()
  sent = []
  view.keyDown(with: keyA(true))
  view.keyUp(with: keyA(false))
  #expect(!sent.contains { $0.contains("MetaLeft") && $0.contains("down") })
  // Back here, ⌘ is let go: the view hears it, and it is not a press.
  view.flagsChanged(with: flags(55, .maskCommand))
  view.releaseModifiers()
  view.flagsChanged(with: flags(55, []))
  sent = []
  view.keyDown(with: keyA(true))
  #expect(!sent.contains { $0.contains("MetaLeft") && $0.contains("down") })
}

@Test func aResetGateForgetsWhatWasHeld() {
  let (gate, clock, sent, chords) = gate()
  gate.key("AltLeft", .down)
  gate.key("MetaLeft", .down)
  gate.reset()
  clock.advance(0.5)
  gate.key("KeyA", .down)
  #expect(chords() == 0)
  #expect(sent() == ["KeyA down"])
}

@Test func lettingGoBeforeTheHoldCancelsTheChord() {
  let (gate, clock, sent, chords) = gate()
  gate.key("AltLeft", .down)
  gate.key("MetaLeft", .down)
  clock.advance(0.2)
  gate.key("MetaLeft", .up)
  clock.advance(0.5)
  #expect(chords() == 0)
  #expect(sent() == ["MetaLeft down", "MetaLeft up"])
}
