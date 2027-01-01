import Foundation
import StreamProtocol
import Testing
@testable import StreamViewerApp

struct RdpCredentialsTests {
  // A service of its own, so the test never touches what a real viewer kept.
  let store = RdpCredentials(service: "LobeHub Remote Desktop Tests \(UUID().uuidString)")

  @Test func keepsTheSignInPerPcAndForgetsIt() {
    defer { store.forget(device: "pc-1") }
    #expect(store.saved(device: "pc-1") == nil)
    store.save(.init(account: "someone@example.com", password: "first"), device: "pc-1")
    store.save(.init(account: "someone@example.com", password: "second"), device: "pc-1")
    #expect(store.saved(device: "pc-1") == .init(account: "someone@example.com", password: "second"))
    #expect(store.saved(device: "pc-2") == nil)
    store.forget(device: "pc-1")
    #expect(store.saved(device: "pc-1") == nil)
  }

  @Test func startsWithWhatWindowsAcceptedElseTheAccountThePcNames() {
    // Kept only once Windows signed the user in: it wins, even an account of its own for Remote Desktop.
    let kept = RdpCredentials.Saved(account: "rdp", password: "secret")
    #expect(RdpCredentials.filled(saved: kept, offered: "MicrosoftAccount\\someone@example.com") == kept)
    #expect(RdpCredentials.filled(saved: kept, offered: nil) == kept)
    #expect(RdpCredentials.filled(saved: nil, offered: "MicrosoftAccount\\someone@example.com") == .init(account: "MicrosoftAccount\\someone@example.com", password: ""))
    #expect(RdpCredentials.filled(saved: nil, offered: nil) == .init(account: "", password: ""))
  }

  @Test func readsTheAccountAPcNamesInItsSources() throws {
    let json = #"{"type":"sources","display":{"available":true},"simulators":[],"platform":"win32","rdpAccount":"someone@example.com"}"#
    guard case let .sources(sources)? = StreamProtocol.parseControl(Data(json.utf8)) else { Issue.record("not sources"); return }
    #expect(sources.rdpAccount == "someone@example.com")
  }
}
