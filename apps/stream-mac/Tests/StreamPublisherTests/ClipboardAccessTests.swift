import StreamProtocol
import Testing
@testable import StreamPublisher

private final class Board: ClipboardBackend, @unchecked Sendable {
  let name: String
  init(_ name: String) { self.name = name }
  func read() throws -> ClipboardContent? { nil }
  func write(_ content: ClipboardContent) throws {}
}

private func name(_ backend: ClipboardBackend?) -> String? { (backend as? Board)?.name }

/// A remote app opened straight from the Dock streams its windows without the desktop ever being
/// selected: copy and paste there reach this Mac's clipboard, as dropped files reach its windows.
@Test func windowsStreamedOnTheirOwnShareThisMacsClipboard() {
  let access = Access()
  let mac = Board("mac")
  access.update(desktopAllowed: true, active: nil, link: nil)
  #expect(name(access.clipboard(mac: mac)) == nil)
  #expect(!access.syncsMacClipboard)

  access.streamedWindows = [7]
  #expect(name(access.clipboard(mac: mac)) == "mac")
  #expect(access.syncsMacClipboard)

  // A viewer the person here has not allowed gets neither.
  access.update(desktopAllowed: false, active: nil, link: nil)
  #expect(!access.syncsMacClipboard)
}

@Test func aSimulatorsClipboardIsItsOwnWhileItIsShown() {
  let access = Access()
  let mac = Board("mac"), phone = Board("phone")
  access.update(desktopAllowed: true, active: (.display, true), link: nil)
  #expect(name(access.clipboard(mac: mac)) == "mac")
  #expect(access.syncsMacClipboard)

  access.update(desktopAllowed: true, active: (.simulator(udid: "A"), true), link: nil)
  access.deviceClipboard = phone
  access.streamedWindows = [7]
  #expect(name(access.clipboard(mac: mac)) == "phone")
  #expect(!access.syncsMacClipboard)
}
