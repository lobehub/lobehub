import AppKit
import Testing
import StreamProtocol
@testable import StreamViewerApp

private func step(_ push: inout TopEdgePush, atTop: Bool, upward: Double, nowMs: Double) -> Bool {
  push.moved(atTop: atTop, upward: upward, nowMs: nowMs)
}

// In full screen the other Mac's menu bar is at the top edge: reaching it must leave it alone, and only
// pushing on against the edge brings this window's toolbar down.

@Test func reachingTheTopEdgeLeavesItToTheRemoteMenuBar() {
  var push = TopEdgePush()
  #expect(!step(&push, atTop: true, upward: 40, nowMs: 0))
  #expect(!step(&push, atTop: true, upward: 30, nowMs: 100))
  #expect(!step(&push, atTop: true, upward: 0, nowMs: 600))
  #expect(!step(&push, atTop: true, upward: 2, nowMs: 700))
}

@Test func pushingOnAgainstTheTopEdgeBringsTheToolbar() {
  var push = TopEdgePush()
  _ = push.moved(atTop: true, upward: 10, nowMs: 0)
  #expect(!step(&push, atTop: true, upward: 10, nowMs: 400))
  #expect(step(&push, atTop: true, upward: 16, nowMs: 450))
}

@Test func leavingTheTopEdgeStartsThePushOver() {
  var push = TopEdgePush()
  _ = push.moved(atTop: true, upward: 0, nowMs: 0)
  _ = push.moved(atTop: true, upward: 20, nowMs: 400)
  _ = push.moved(atTop: false, upward: 0, nowMs: 450)
  _ = push.moved(atTop: true, upward: 0, nowMs: 460)
  #expect(!step(&push, atTop: true, upward: 30, nowMs: 500))
}

@MainActor @Test func inFullScreenTheViewMenuShowsAndHidesTheToolbar() {
  var state = ViewerMenuBar.State(statsShown: false, sound: true, clipboardSync: nil, pinned: false, live: true)
  var toggled = 0
  let bar = ViewerMenuBar(appName: "Mac Studio", hooks: .init(
    state: { state }, fit: {}, toggleStats: {}, toggleSound: {}, sendClipboard: {}, fetchClipboard: {},
    toggleSync: {}, togglePin: {}, toggleToolbar: { toggled += 1 }))
  let view = bar.menu.items[2].submenu!
  bar.menuNeedsUpdate(view)
  #expect(!view.items.contains { $0.title == T("streaming.menu.showToolbar") })
  state.fullScreen = true
  state.toolbarShown = false
  bar.menuNeedsUpdate(view)
  let show = view.items.first { $0.title == T("streaming.menu.showToolbar") }
  #expect(show?.keyEquivalent == "t" && show?.keyEquivalentModifierMask == [.control, .command])
  if let show { _ = show.target?.perform(show.action, with: show) }
  #expect(toggled == 1)
  state.toolbarShown = true
  bar.menuNeedsUpdate(view)
  #expect(view.items.contains { $0.title == T("streaming.menu.hideToolbar") })
}

@Test func inFullScreenTheToolbarShortcutsStayOnThisMac() {
  func key(_ characters: String, _ flags: NSEvent.ModifierFlags) -> NSEvent {
    NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: 0, context: nil,
                     characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: 0)!
  }
  #expect(FullScreenKeys.staysLocal(key("t", [.control, .command]), fullScreen: true))
  #expect(FullScreenKeys.staysLocal(key("f", [.control, .command]), fullScreen: true))
  #expect(!FullScreenKeys.staysLocal(key("t", [.control, .command]), fullScreen: false))
  #expect(!FullScreenKeys.staysLocal(key("t", [.command]), fullScreen: true))
  #expect(!FullScreenKeys.staysLocal(key("f", [.control, .command, .shift]), fullScreen: true))
}

@Test func inFullScreenTheRemoteSpaceShortcutsStayOnThisMac() {
  func arrow(_ key: Int, _ flags: NSEvent.ModifierFlags) -> NSEvent {
    let c = String(Character(UnicodeScalar(key)!))
    return NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags.union([.function, .numericPad]), timestamp: 0,
                            windowNumber: 0, context: nil, characters: c, charactersIgnoringModifiers: c, isARepeat: false, keyCode: 0)!
  }
  #expect(FullScreenKeys.staysLocal(arrow(NSLeftArrowFunctionKey, [.control, .option]), fullScreen: true))
  #expect(FullScreenKeys.staysLocal(arrow(NSUpArrowFunctionKey, [.control, .option]), fullScreen: true))
  // ⌃← is the other Mac's own space shortcut: it goes there.
  #expect(!FullScreenKeys.staysLocal(arrow(NSLeftArrowFunctionKey, [.control]), fullScreen: true))
  #expect(!FullScreenKeys.staysLocal(arrow(NSLeftArrowFunctionKey, [.control, .option]), fullScreen: false))
}

@MainActor @Test func theViewMenuSwitchesTheOtherMacsSpaces() {
  var state = ViewerMenuBar.State(statsShown: false, sound: true, clipboardSync: nil, pinned: false, live: true)
  var sent: [InputMessage.Gesture.Kind] = []
  let bar = ViewerMenuBar(appName: "Mac Studio", hooks: .init(
    state: { state }, fit: {}, toggleStats: {}, toggleSound: {}, sendClipboard: {}, fetchClipboard: {},
    toggleSync: {}, togglePin: {}, remoteGesture: { sent.append($0) }))
  let view = bar.menu.items[2].submenu!
  bar.menuNeedsUpdate(view)
  let next = view.items.first { $0.title == T("streaming.menu.nextSpace") }
  #expect(next?.keyEquivalentModifierMask == [.control, .option])
  if let next { _ = next.target?.perform(next.action, with: next) }
  let mission = view.items.first { $0.title == T("streaming.menu.missionControl") }
  if let mission { _ = mission.target?.perform(mission.action, with: mission) }
  #expect(sent == [.spaceRight, .missionControl])
  // A Windows PC, or a stream that is not live, has no spaces to switch.
  state.live = false
  bar.menuNeedsUpdate(view)
  #expect(!view.items.contains { $0.title == T("streaming.menu.nextSpace") })
}

// A Mac with a camera notch keeps full screen below a band at the top: that band is where this Mac's
// menu bar and the toolbar come down, as any full-screen app's do. Without a notch the other Mac's
// menu bar is at the top edge, so only a push there brings the toolbar (TopEdgePush).
@Test func underANotchTheBandAtTheTopBringsThisMacsMenuBarAndTheToolbar() {
  #expect(FullScreenChrome.presentation(notched: true) == [.fullScreen, .hideDock, .autoHideMenuBar])
  #expect(FullScreenChrome.presentation(notched: false) == [.fullScreen, .hideDock, .hideMenuBar])
  #expect(FullScreenChrome.inBand(pointerY: 1215, windowTop: 1205))
  #expect(!FullScreenChrome.inBand(pointerY: 1204, windowTop: 1205))
}
