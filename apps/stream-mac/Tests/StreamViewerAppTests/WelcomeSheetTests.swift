import Foundation
import Testing
@testable import StreamViewerApp

@Test func theWelcomeShowsOnceOnThisMac() throws {
  let defaults = try #require(UserDefaults(suiteName: "welcome-\(UUID().uuidString)"))
  #expect(WelcomeSheet.take(defaults))
  #expect(!WelcomeSheet.take(defaults))
  #expect(!WelcomeSheet.take(defaults))
}

@Test func aPcGetsItsOwnWelcomeOnceToo() throws {
  let defaults = try #require(UserDefaults(suiteName: "welcome-\(UUID().uuidString)"))
  // A Mac was shown before: the first PC still gets the PC's welcome.
  #expect(WelcomeSheet.take(.mac, defaults))
  #expect(WelcomeSheet.take(.pc, defaults))
  #expect(!WelcomeSheet.take(.pc, defaults))
  #expect(!WelcomeSheet.take(.mac, defaults))
}

@Test func aPcsWelcomeLeavesOutWhatOnlyAMacDoes() {
  #expect(WelcomeSheet.rows(.mac, rdp: false).map(\.key) == ["popOut", "apps", "keys"])
  #expect(WelcomeSheet.rows(.pc, rdp: false).map(\.key) == ["pcKeys", "pcFiles"])
  // Remote Desktop only where the PC offers it.
  #expect(WelcomeSheet.rows(.pc, rdp: true).map(\.key) == ["pcKeys", "pcFiles", "pcRdp"])
}

@Test func aPcThatStreamsItsWindowsSaysTheyPopOutFirst() {
  #expect(WelcomeSheet.rows(.pc, rdp: true, windows: true).map(\.key) == ["pcPopOut", "pcKeys", "pcFiles", "pcRdp"])
  #expect(WelcomeSheet.rows(.pc, rdp: false, windows: false).map(\.key) == ["pcKeys", "pcFiles"])
}
