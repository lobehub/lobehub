import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

@MainActor
private func keyEvent(_ type: NSEvent.EventType, _ keyCode: UInt16, repeat isARepeat: Bool = false) -> NSEvent {
  NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
                   characters: "a", charactersIgnoringModifiers: "a", isARepeat: isARepeat, keyCode: keyCode)!
}

@MainActor
private func keys(_ view: RemoteView) -> [String] {
  var out: [String] = []
  view.onInput = { if case let .key(key) = $0 { out.append("\(key.code) \(key.phase.rawValue)") } }
  return out
}

@MainActor
@Test func holdingAKeyRepeatsItOnTheDesktop() {
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 100, height: 100))
  var sent: [String] = []
  view.onInput = { if case let .key(key) = $0 { sent.append("\(key.code) \(key.phase.rawValue)") } }
  view.keyDown(with: keyEvent(.keyDown, 51))
  view.keyDown(with: keyEvent(.keyDown, 51, repeat: true))
  view.keyDown(with: keyEvent(.keyDown, 51, repeat: true))
  view.keyUp(with: keyEvent(.keyUp, 51))
  #expect(sent == ["Backspace down", "Backspace down", "Backspace down", "Backspace up"])
}

@MainActor
@Test func aDeviceRepeatsKeysItself() {
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 100, height: 100))
  view.forwardsRepeats = false
  var sent: [String] = []
  view.onInput = { if case let .key(key) = $0 { sent.append("\(key.code) \(key.phase.rawValue)") } }
  view.keyDown(with: keyEvent(.keyDown, 51))
  view.keyDown(with: keyEvent(.keyDown, 51, repeat: true))
  #expect(sent == ["Backspace down"])
}

@MainActor
@Test func leavingTheWindowLetsGoOfEveryKeyStillHeld() {
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 100, height: 100))
  var sent: [String] = []
  view.onInput = { if case let .key(key) = $0 { sent.append("\(key.code) \(key.phase.rawValue)") } }
  view.keyDown(with: keyEvent(.keyDown, 123)) // ←, held while switching away
  view.releaseKeys()
  #expect(sent == ["ArrowLeft down", "ArrowLeft up"])
  view.releaseKeys()
  #expect(sent.count == 2)
}
