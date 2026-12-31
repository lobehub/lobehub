import AppKit
import CoreGraphics
import StreamProtocol
import Testing
@testable import StreamViewerApp

private let screen = CGRect(x: 0, y: 25, width: 1440, height: 875) // visible frame under a menu bar

@Test func aRemoteWindowLandsAtTheSamePlaceFromTheTopLeft() {
  let frame = FusionWindow.localFrame(WindowFrame(x: 100, y: 80, width: 500, height: 300), screen: screen)
  #expect(frame == CGRect(x: 100, y: 900 - 80 - 300, width: 500, height: 300))
}

@Test func aChildStaysAsFarFromItsParentsTopLeftAsThere() {
  let parentRemote = WindowFrame(x: 100, y: 80, width: 500, height: 300)
  let parentLocal = CGRect(x: 300, y: 400, width: 500, height: 300) // top at 700
  let menu = FusionWindow.childFrame(WindowFrame(x: 140, y: 110, width: 200, height: 120), parentRemote: parentRemote, parentLocal: parentLocal)
  #expect(menu == CGRect(x: 340, y: 700 - 30 - 120, width: 200, height: 120))
}

@Test func aRemoteWindowOffThisScreenIsKeptOnIt() {
  // Further right and lower than this screen reaches (a bigger remote display).
  let frame = FusionWindow.localFrame(WindowFrame(x: 2400, y: 1300, width: 600, height: 400), screen: screen)
  #expect(frame == CGRect(x: 1440 - 600, y: 25, width: 600, height: 400))
  // Larger than this screen: shrunk to it.
  let big = FusionWindow.localFrame(WindowFrame(x: 0, y: 0, width: 3000, height: 2000), screen: screen)
  #expect(big == screen)
}

@Test func onALockedMacTheWindowsSaySoAndTakeNoInput() {
  var state = ProxyState()
  #expect(state.takesInput && state.notice == nil)
  state.busy = true
  #expect(state.takesInput && state.notice != nil)
  state.locked = true
  // Typing would go into the lock screen's password field.
  #expect(!state.takesInput)
  #expect(state.notice?.contains("locked") == true)
  state.locked = false
  #expect(state.takesInput)
}

@Test func puttingAWindowBackTakesWhatIsAttachedUnderItFirst() {
  // 2 is a badge on 1, 3 a panel on the badge, 4 a panel of another window.
  let parents = [2: 1, 3: 2, 4: 9]
  #expect(FusionWindow.family(of: 1, parents: parents) == [3, 2, 1])
  #expect(FusionWindow.family(of: 9, parents: parents) == [4, 9])
  #expect(FusionWindow.family(of: 5, parents: parents) == [5])
}

@Test func dockReopenCoalescesClicksAndAllowsRetryAfterReinstall() {
  var launch = ProxyLaunch()
  let first = launch.begin()
  let repeated = launch.begin()
  #expect(first)
  #expect(!repeated)
  var reply = ControlMessage.Windows(windows: [])
  reply.launchBundleId = "other"
  reply.launchFailure = .missing
  let unrelated = launch.receive(reply, for: "mine")
  #expect(unrelated == nil)
  reply.launchBundleId = "mine"
  let missing = launch.receive(reply, for: "mine")
  #expect(missing?.failure == .missing)
  let retry = launch.begin()
  #expect(retry)
  let legacy = ControlMessage.Windows(windows: [
    .init(app: "Other", id: 1, title: "", bundleId: "other"),
    .init(app: "Mine", id: 2, title: "", bundleId: "mine"),
  ])
  let opened = launch.receive(legacy, for: "mine")
  #expect(opened?.windows.map(\.id) == [2])
  #expect(opened?.failure == nil)
}

@Test func anEmptyLegacyWindowListDoesNotImplyUninstall() {
  var launch = ProxyLaunch()
  _ = launch.begin()
  let result = launch.receive(.init(windows: []), for: "mine")
  #expect(result?.failure == .noWindow)
}

@MainActor @Test func aWindowWithoutButtonsOfItsOwnShowsNoTrafficLights() {
  // A PC's window keeps its own title bar buttons: window-frame comes without buttons.
  let fusion = FusionWindow(windowId: 0x1234, title: "Notepad")
  defer { fusion.window.close() }
  fusion.follow(WindowFrame(x: 100, y: 100, width: 800, height: 600))
  fusion.showButtons(nil)
  for kind: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
    #expect(fusion.window.standardWindowButton(kind)?.isHidden != false)
  }
}

@MainActor @Test func aNoticeLongerThanItsWindowLeavesTheWindowItsRemoteWidth() {
  // A narrow window (a PC's Calculator, 323 points) must stay the remote window's shape: a wider
  // window stretches the picture sideways.
  let fusion = FusionWindow(windowId: 0x4242, title: "Calculator")
  defer { fusion.window.close() }
  fusion.follow(WindowFrame(x: 100, y: 100, width: 323, height: 534))
  fusion.setNotice("Someone is using that Mac: its windows are not brought forward for you")
  fusion.window.layoutIfNeeded()
  fusion.follow(WindowFrame(x: 120, y: 100, width: 323, height: 534))
  fusion.window.layoutIfNeeded()
  #expect(fusion.window.frame.width == 323)
}

@MainActor @Test func putBackShowsOnlyWhileOptionCommandIsHeld() {
  let fusion = FusionWindow(windowId: 7, title: "Safari")
  defer { fusion.window.close() }
  #expect(!fusion.putBackOffered)
  fusion.view.onChord?()
  #expect(fusion.putBackOffered)
  fusion.view.onChordEnd?()
  #expect(!fusion.putBackOffered)
}
