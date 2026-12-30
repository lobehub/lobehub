import Foundation
import Testing
@testable import StreamViewerApp

@Test func theWelcomeShowsOnceOnThisMac() throws {
  let defaults = try #require(UserDefaults(suiteName: "welcome-\(UUID().uuidString)"))
  #expect(WelcomeSheet.take(defaults))
  #expect(!WelcomeSheet.take(defaults))
  #expect(!WelcomeSheet.take(defaults))
}
