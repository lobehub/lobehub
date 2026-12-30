import Testing
@testable import StreamHelper

private let watching = PublishingSession(id: "a", source: .init(kind: "display"), startedAt: 1, viewerName: "Air")
private let fused = PublishingSession(id: "b", source: nil, startedAt: 2, viewerName: "Air", windows: ["Main.swift"])

@Test func theMenuBarItemStaysWhileWindowsAreStreamedEvenWithLobeHubThere() {
  #expect(!HelperIndicator(appPresent: true, sessions: [watching]).visible) // LobeHub's own indicator shows it
  #expect(HelperIndicator(appPresent: true, sessions: [watching, fused]).visible)
  #expect(HelperIndicator(appPresent: false, sessions: [watching]).visible)
  #expect(!HelperIndicator(appPresent: false, sessions: []).visible)
}
