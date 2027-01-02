import Foundation
import Testing
@testable import StreamViewerApp

@Test func showsTheSixDigitsAsTwoGroupsReadAloud() {
  #expect(RemoteWindow.groupedCode("503091") == "503 091")
  #expect(RemoteWindow.groupedCode("12") == "12")
}

@Test func asksToCompareTheDigitsInTheWordsOfTheElectronViewer() {
  let table = [
    "streaming.access.consent.compareTitle": "Compare the digits with {{name}}",
    "streaming.access.consent.stepCompare": "{{name}} shows six digits.",
  ]
  let t: (String, [String: String]) -> String = { key, values in
    values.reduce(table[key] ?? key) { $0.replacingOccurrences(of: "{{\($1.key)}}", with: $1.value) }
  }
  let card = RemoteWindow.compareCard(code: "503091", name: "Studio", t: t)
  #expect(card.title == "Compare the digits with Studio")
  #expect(card.steps == ["Studio shows six digits."])
  #expect(card.code == "503 091")
}
