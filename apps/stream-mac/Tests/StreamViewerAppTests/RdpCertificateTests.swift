import Foundation
import Testing

@testable import StreamViewerApp

@Suite struct RdpCertificateTests {
  @Test func theFirstAnswerIsTheOneFreeRdpGets() {
    let answer = RdpAnswer()
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) {
      answer.give(true)
      answer.give(false)
    }
    #expect(answer.wait() == true)
  }

  @Test func anAnswerGivenBeforeTheWaitIsKept() {
    let answer = RdpAnswer()
    answer.give(false)
    #expect(answer.wait() == false)
  }

  @Test func theFingerprintReadsInFourLinesOfEightBytes() {
    let bytes = (0..<32).map { String(format: "%02X", $0) }
    let lines = RdpCertificatePanel.lines(bytes.joined(separator: ":"))
    #expect(lines.count == 4)
    #expect(lines[0] == bytes[0..<8].joined(separator: ":"))
    #expect(lines[3] == bytes[24..<32].joined(separator: ":"))
  }

  @Test func aShortFingerprintStaysOnOneLine() {
    #expect(RdpCertificatePanel.lines("AA:BB") == ["AA:BB"])
  }
}
