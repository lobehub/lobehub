import AppKit
import StreamProtocol
import StreamProtocol
import Testing
@testable import StreamViewerApp

private func state(_ source: StreamSource?, connection: ViewerToolbarState.Connection = .connected, sync: Bool? = false) -> ViewerToolbarState {
  var state = ViewerToolbarState()
  state.source = source
  state.connection = connection
  state.clipboardSync = sync
  state.sources = .init(quality: true, scale: true)
  return state
}

@Test func theDesktopShowsTheElectronActionsInOrder() {
  let items = state(.display).items.map(\.action)
  #expect(items == [.fit, .layers, .sound, .clipboard, .quality, .stats])
  // Every window's outline is of the whole screen: a single window shown has none to offer.
  #expect(state(.display).item(.layers)?.enabled == true)
  #expect(state(.window(windowId: 3)).item(.layers)?.enabled == false)
  var shown = state(.display)
  shown.layersShown = true
  #expect(shown.item(.layers)?.active == true)
  #expect(state(.display).windowPicker == .shown(active: false))
  #expect(state(.window(windowId: 3)).windowPicker == .shown(active: true))
}

@Test func aWindowsPcOffersNoSingleWindowsAndTakesNoFiles() {
  var pc = state(.display)
  pc.sources = .init(quality: true, scale: false, files: false, windows: false)
  #expect(pc.windowPicker == .hidden)
  #expect(pc.items.map(\.action) == [.fit, .sound, .clipboard, .quality, .stats])
  #expect(!pc.takesFiles)
  // A Mac, also one that predates the fields, keeps both.
  #expect(state(.display).takesFiles)
  #expect(state(.display).windowPicker == .shown(active: false))
}

@Test func aPcThatStreamsItsWindowsOffersThemBesideRemoteDesktop() {
  var pc = state(.display)
  pc.windowsHost = true
  pc.sources = .init(quality: true, scale: false, files: true, windows: true)
  pc.rdpAvailable = true
  #expect(pc.windowPicker == .shown(active: false))
  #expect(pc.items.map(\.action).contains(.layers))
  pc.source = .window(windowId: 0x1234)
  #expect(pc.windowPicker == .shown(active: true))
  // While Remote Desktop shows the PC, its windows are not streamed one by one.
  pc.rdpActive = true
  #expect(pc.windowPicker == .hidden)
}

@Test func aPhoneHasItsButtonsInTheTitleBarAndAMenuForTheRest() {
  let items = state(.android(serial: "p")).items.map(\.action)
  #expect(items == [.fit, .sound, .clipboard, .back, .home, .recents, .deviceButtons, .quality, .stats])
  #expect(state(.android(serial: "p")).deviceButtons == [.lock, .volumeUp, .volumeDown])
  #expect(state(.android(serial: "p")).windowPicker == .hidden)
}

@Test func aSimulatorOffersItsFrameFoldAndButtons() {
  var simulator = state(.simulator(udid: "s"))
  simulator.foldable = true
  #expect(simulator.items.map(\.action) == [.fit, .sound, .clipboard, .deviceFrame, .fold, .deviceButtons, .quality, .stats])
  #expect(simulator.deviceButtons == [.home, .lock, .volumeUp, .volumeDown])
  // A device's picture is its own size: only the bitrate is offered.
  #expect(simulator.qualityGroups.map(\.kind) == [.maxBitrate])
  #expect(state(.display).qualityGroups.map(\.kind) == [.maxShortSide, .scale, .maxBitrate])
}

@Test func nothingActsBeforeThePictureIsLive() {
  // As in the Electron viewer: live once the host says what it streams, until the session ends.
  let connecting = state(nil, connection: .connecting)
  #expect(!state(.display, connection: .ended).item(.sound)!.enabled)
  for action in [ViewerToolbarState.Action.fit, .sound, .clipboard, .quality] {
    #expect(connecting.item(action)?.enabled == false)
  }
  #expect(connecting.item(.stats)?.enabled == true)
  var pending = state(.display)
  pending.consentPending = true
  #expect(pending.item(.quality)?.enabled == false)
}

@Test func syncIsOfferedForTheDesktopOnlyAndLightsTheButton() {
  #expect(state(.display, sync: true).item(.clipboard)?.active == true)
  #expect(state(.display, sync: true).syncOffered)
  #expect(!state(.simulator(udid: "s"), sync: true).syncOffered)
  #expect(state(.simulator(udid: "s"), sync: true).item(.clipboard)?.active == false)
}

@Test func anOlderHostCannotChangeTheQualityAndTheTooltipSaysWhy() {
  var old = state(.display)
  old.sources = .init(quality: false, scale: false)
  #expect(old.item(.quality)?.enabled == false)
  #expect(old.qualityOutdated)
  // Pixel density only where the host follows it.
  old.sources = .init(quality: true, scale: false)
  #expect(old.qualityGroups.map(\.kind) == [.maxShortSide, .maxBitrate])
}

@Test func aLimitLightsTheQualityButton() {
  var limited = state(.display)
  #expect(limited.item(.quality)?.active == false)
  limited.quality = StreamQuality(maxBitrate: 10_000_000)
  #expect(limited.item(.quality)?.active == true)
}

@Test func theQualityChoicesAreRememberedPerMac() {
  let store = QualityPreference(defaults: .init(suiteName: "lh-quality-\(UInt32.random(in: 0...UInt32.max))")!, deviceId: "air")
  #expect(store.read() == StreamQuality())
  store.write(StreamQuality(maxBitrate: 25_000_000, maxShortSide: 1080))
  #expect(store.read() == StreamQuality(maxBitrate: 25_000_000, maxShortSide: 1080))
  // A value the menu no longer offers reads as automatic.
  store.write(StreamQuality(maxBitrate: 7))
  #expect(store.read() == StreamQuality())
}

@Test func theSubtitleSaysWhatIsShownThenHowItIsConnected() {
  #expect(ViewerToolbar.subtitle(shown: "MacBook Air", deviceName: "MacBook Air", connection: "Connected") == "Connected")
  #expect(ViewerToolbar.subtitle(shown: "", deviceName: "MacBook Air", connection: "Connecting") == "Connecting")
  #expect(ViewerToolbar.subtitle(shown: "iPhone 17 Pro", deviceName: "MacBook Air", connection: "Connected") == "iPhone 17 Pro · Connected")
}

@Test func eachActionHasItsCapsule() {
  #expect([.fit, .layers, .rdp, .rdpScale].allSatisfy { ViewerToolbar.Group.of($0) == .view })
  #expect([.sound, .clipboard, .quality].allSatisfy { ViewerToolbar.Group.of($0) == .media })
  #expect([.back, .home, .recents, .deviceFrame, .fold, .deviceButtons].allSatisfy { ViewerToolbar.Group.of($0) == .device })
  #expect(ViewerToolbar.Group.of(.stats) == .info)
}

@Test func theToolbarHasOneGlassGroupPerKindOfAction() {
  var state = ViewerToolbarState()
  state.connection = .connected
  state.source = .display
  let ids = ViewerToolbar.identifiers(for: state).map(\.rawValue)
  // The window list is a group of its own: choosing what to show is not fitting the window.
  #expect(ids == ["navigation", "title", "NSToolbarFlexibleSpaceItem", "action.fit", "action.layers", "NSToolbarSpaceItem",
                  "action.sound", "action.clipboard", "action.quality", "NSToolbarSpaceItem", "stats", "pin"])
  // High-performance mode (RDP) is a toggle beside Fit on the right, not a source to pick.
  var pc = state
  pc.sources = .init(windows: false)
  pc.rdpAvailable = true
  let pcIds = ViewerToolbar.identifiers(for: pc, picker: false).map(\.rawValue)
  #expect(Array(pcIds.prefix(4)) == ["title", "NSToolbarFlexibleSpaceItem", "action.fit", "action.rdp"])
  pc.rdpActive = true
  #expect(pc.item(.rdp)?.active == true)
  // A PC offers only its desktop: no picker, the title first.
  #expect(!ViewerToolbar.picksSources(windows: false, otherSources: false))
  #expect(ViewerToolbar.picksSources(windows: nil, otherSources: false))
  #expect(ViewerToolbar.picksSources(windows: false, otherSources: true))
  #expect(ViewerToolbar.identifiers(for: state, picker: false).first?.rawValue == "title")
  // What is shown, then which window of it: one capsule before the title.
  #expect(ViewerToolbar.navigation(for: state).map(\.rawValue) == ["source", "windows"])
  // A phone adds its buttons as a group of their own; it has no window picker.
  state.source = .android(serial: "x")
  let phone = ViewerToolbar.identifiers(for: state).map(\.rawValue)
  #expect(ViewerToolbar.navigation(for: state).map(\.rawValue) == ["source"])
  #expect(phone.contains("action.back") && phone.contains("action.deviceButtons"))
  #expect(phone.filter { $0 == "NSToolbarSpaceItem" }.count == 3)
}

@Test func highPerformanceModeOffersItsScaleBesideTheToggle() {
  var pc = ViewerToolbarState()
  pc.connection = .connected
  pc.source = .display
  pc.sources = .init(windows: false)
  pc.rdpAvailable = true
  // Before RDP, the stream's own controls; no scale for a session not up.
  #expect(pc.item(.rdpScale) == nil)
  pc.rdpActive = true
  #expect(pc.items.map(\.action) == [.fit, .rdp, .rdpScale, .stats])
  #expect(ViewerToolbar.Group.of(.rdpScale) == .view)
  let ids = ViewerToolbar.identifiers(for: pc, picker: false).map(\.rawValue)
  #expect(Array(ids.prefix(5)) == ["title", "NSToolbarFlexibleSpaceItem", "action.fit", "action.rdp", "action.rdpScale"])
}

@MainActor @Test func theScaleMenuChecksTheScaleInUseAndSaysWhatEachCosts() {
  let toolbar = ViewerToolbar(deviceName: "PC")
  var state = ViewerToolbarState()
  state.rdpActive = true
  toolbar.apply(state)
  var chosen: RdpScale?
  toolbar.onRdpScale = { chosen = $0 }
  let menu = toolbar.rdpScaleMenu()
  let rows = menu.items.filter { !$0.isSectionHeader }
  #expect(rows.map(\.title) == [T("streaming.rdp.scaleSharp"), T("streaming.rdp.scaleFast")])
  #expect(rows.map(\.state) == [.on, .off])
  state.rdpSharp = false
  toolbar.apply(state)
  #expect(toolbar.rdpScaleMenu().items.filter { !$0.isSectionHeader }.map(\.state) == [.off, .on])
  (rows[1] as? ClosureMenuItem).map { _ = $0.target?.perform($0.action) }
  #expect(chosen == .fast)
}

@MainActor private func titles(_ menu: NSMenu) -> [String] { menu.items.map(\.title) }

@MainActor @Test func theWindowListIsAskedForOnceConnectedSoTheMenuOpensWithIt() {
  let toolbar = ViewerToolbar(deviceName: "Air")
  var asked = 0
  toolbar.onListWindows = { asked += 1 }
  var state = ViewerToolbarState()
  state.source = .display
  state.connection = .connecting
  toolbar.apply(state)
  #expect(asked == 0)
  state.connection = .connected
  toolbar.apply(state)
  #expect(asked == 1)
  toolbar.apply(state)
  #expect(asked == 1)
  toolbar.show(windows: [WindowEntry(app: "Ghostty", id: 7, title: "caffeinate")])
  toolbar.menuNeedsUpdate(toolbar.windowsMenu)
  #expect(titles(toolbar.windowsMenu).contains("caffeinate"))
  #expect(!titles(toolbar.windowsMenu).contains(T("streaming.window.loading")))
  // It pops up from its segment and shows every item, the whole desktop first.
  #expect(toolbar.windowsMenu.items.first?.title == T("streaming.window.desktop"))
}

@MainActor @Test func aListArrivingWhileTheMenuIsOpenFillsItWithoutReopening() {
  let toolbar = ViewerToolbar(deviceName: "Air")
  var state = ViewerToolbarState()
  state.source = .display
  state.connection = .connected
  toolbar.apply(state)
  toolbar.menuNeedsUpdate(toolbar.windowsMenu)
  #expect(titles(toolbar.windowsMenu).contains(T("streaming.window.loading")))
  toolbar.show(windows: [WindowEntry(app: "Ghostty", id: 7, title: "caffeinate")])
  #expect(titles(toolbar.windowsMenu).contains("caffeinate"))
  #expect(!titles(toolbar.windowsMenu).contains(T("streaming.window.loading")))
}
