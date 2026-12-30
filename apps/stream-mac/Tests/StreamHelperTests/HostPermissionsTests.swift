import Foundation
import Testing
@testable import StreamHelper

@Test func theChecklistListsWhatViewingNeedsFirstThenWhatHelps() {
  let rows = HostChecklist.rows(HostPermissions(screen: true, accessibility: false, inputMonitoring: false), localNetworkDenied: false)
  #expect(rows.map(\.permission) == ["screen", "accessibility", "inputMonitoring", "localNetwork"])
  #expect(rows.map(\.required) == [true, true, false, false])
  #expect(rows.map(\.state) == [.allowed, .missing, .missing, .unknown])
  #expect(!HostChecklist.ready(rows))
}

@Test func localNetworkIsMissingOnlyOnceMacOSRefusedIt() {
  let rows = HostChecklist.rows(HostPermissions(screen: true, accessibility: true, inputMonitoring: true), localNetworkDenied: true)
  #expect(rows.last?.state == .missing)
  // What viewing needs is there: the optional rows do not hold it back.
  #expect(HostChecklist.ready(rows))
}

@Test func aFreshProcessAnswersWithOneLineOfJSON() throws {
  let line = HostPermissions(screen: true, accessibility: false, inputMonitoring: true).line
  #expect(HostPermissions(line: line) == HostPermissions(screen: true, accessibility: false, inputMonitoring: true))
  #expect(HostPermissions(line: Data("denied\n".utf8)) == nil)
}
