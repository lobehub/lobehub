import Foundation
import Testing
@testable import StreamViewerApp

private let copy: [String: String] = [
  "streaming.ended.title": "Remote view ended",
  "streaming.ended.unknown": "The session ended",
  "streaming.ended.busy": "Busy",
  "streaming.ended.code": "Code",
  "streaming.remoteControlGuide.title": "{{name}} has not turned on remote control",
  "streaming.remoteControlGuide.step1": "one",
  "streaming.remoteControlGuide.step2": "two",
  "streaming.remoteControlGuide.step3": "three",
  "streaming.remoteControlGuide.outro": "outro",
]

private func t(_ key: String, _ values: [String: String]) -> String {
  var text = copy[key] ?? key
  for (name, value) in values { text = text.replacingOccurrences(of: "{{\(name)}}", with: value) }
  return text
}

@Test func anEndedCardSaysWhyAndKeepsTheCode() {
  let card = RemoteWindow.endedCard("busy", sessionId: "256011d8-10d0-4828-aaa6-236f429be1e8", name: "PC", t: t)
  #expect(card.title == "Remote view ended")
  #expect(card.detail == "Busy")
  #expect(card.steps.isEmpty)
  #expect(card.code == "Code busy · 256011d8")
}

@Test func aCodeWithoutWordsStillShowsAsItCame() {
  let card = RemoteWindow.endedCard("something_new", sessionId: nil, name: "PC", t: t)
  #expect(card.detail == "The session ended")
  #expect(card.code == "Code something_new")
  #expect(RemoteWindow.endedCard(nil, sessionId: nil, name: "PC", t: t).code == "Code unknown")
}

@Test func aPcWithoutRemoteControlShowsHowToTurnItOn() {
  let card = RemoteWindow.endedCard("remote_control_off", sessionId: nil, name: "Innei PC", t: t)
  #expect(card.title == "Innei PC has not turned on remote control")
  #expect(card.steps == ["one", "two", "three"])
  #expect(card.detail == "outro")
}

@Test func theDetailsToCopyNameTheSessionAndTheComputer() {
  let at = Date(timeIntervalSince1970: 1_798_639_173)
  let text = RemoteWindow.endedDetails("remote_control_off", sessionId: "s-1", deviceId: "dev-1", name: "PC", at: at)
  #expect(text == "LobeHub remote view ended\nreason: remote_control_off\nsession: s-1\ncomputer: PC (dev-1)\nat: 2026-12-30T13:59:33Z")
}

/// The words the helper and this viewer end a session with, in the locale files they read.
@Test func everyEndTheMacHelperReportsHasWords() throws {
  let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  let data = try Data(contentsOf: root.appendingPathComponent("locales/en-US/device.json"))
  let table = try #require(try JSONSerialization.jsonObject(with: data) as? [String: String])
  let missing = RemoteWindow.endsTheMacReports.filter { table["streaming.ended.\($0)"] == nil }
  #expect(missing.isEmpty)
}
