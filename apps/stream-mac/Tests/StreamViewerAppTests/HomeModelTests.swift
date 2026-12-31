import Foundation
import StreamLink
import Testing
@testable import StreamViewerApp

private let now = ISO8601DateFormatter().date(from: "2026-12-31T15:00:00Z")!
private let calendar: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()

private func device(_ id: String, online: Bool = true, platform: String? = "darwin", canStream: Bool? = nil) -> HomeDevice {
  HomeDevice(id: id, name: id.uppercased(), platform: platform, online: online, lastSeen: now, canStream: canStream ?? online)
}

private func app(_ device: String, _ name: String?, id: String) -> ProxyAppInfo {
  ProxyAppInfo(url: URL(fileURLWithPath: "/Apps/\(device)/\(name ?? device).app"), identifier: id, deviceId: device,
               bundleId: name.map { "com.remote.\($0)" }, appName: name)
}

private func build(devices: [HomeDevice]?, signedIn: Bool? = true, apps: [ProxyAppInfo] = [], running: Set<String> = [],
                   recents: [RecentEntry] = []) -> HomeModel {
  HomeModel(devices: devices, signedIn: signedIn, apps: apps, running: running, recents: recents,
            thumbnail: { $0 == "pc" ? URL(fileURLWithPath: "/t/pc.jpg") : nil },
            connection: { $0 == "pc" ? LastConnection(route: "lan", rttMs: 1) : nil }, now: now, calendar: calendar)
}

@Test func statesFollowTheSignInAndTheList() {
  #expect(build(devices: nil, signedIn: nil).state == .loading)
  #expect(build(devices: [], signedIn: false).state == .signedOut)
  #expect(build(devices: [], signedIn: true).state == .empty)
  #expect(build(devices: [device("pc")]).state == .ready)
}

@Test func theFirstOnlineComputerIsSelected() {
  let model = build(devices: [device("mini", online: false), device("pc"), device("studio")])
  #expect(model.defaultSelection == "pc")
  #expect(build(devices: [device("mini", online: false)]).defaultSelection == "mini")
}

@Test func onlyAWindowsPCOffersHighPerformance() {
  let model = build(devices: [device("pc", platform: "win32"), device("studio")])
  #expect(model.computers.map(\.highPerformance) == [true, false])
}

@Test func eachComputerHasItsAppsLastUsedFirst() {
  let apps = [app("pc", "Calculator", id: "p.calc"), app("pc", "Notepad", id: "p.note"), app("pc", nil, id: "p.viewer"),
              app("studio", "Terminal", id: "s.term")]
  let recents = [RecentEntry(deviceId: "pc", name: "PC", bundleId: "com.remote.Notepad", appName: "Notepad", at: now)]
  let model = build(devices: [device("pc"), device("studio")], apps: apps, running: ["p.calc"], recents: recents)
  let pc = model.computers[0]
  #expect(pc.apps.map(\.name) == ["Notepad", "Calculator"])
  #expect(pc.apps.map(\.running) == [false, true])
  #expect(pc.thumbnail?.lastPathComponent == "pc.jpg")
  #expect(model.computers[1].apps.map(\.name) == ["Terminal"])
  #expect(model.computers[1].thumbnail == nil)
}

@Test func recentsFallIntoDays() {
  let day: TimeInterval = 86_400
  let recents = [
    RecentEntry(deviceId: "pc", name: "PC", at: now.addingTimeInterval(-600)),
    RecentEntry(deviceId: "studio", name: "STUDIO", at: now.addingTimeInterval(-day)),
    RecentEntry(deviceId: "gone", name: "Old Mac", at: now.addingTimeInterval(-5 * day)),
  ]
  let model = build(devices: [device("pc"), device("studio", online: false)], recents: recents)
  #expect(model.recentSections.map(\.day) == [.today, .yesterday, .earlier])
  #expect(model.recentSections[0].rows.first?.online == true)
  #expect(model.recentSections[1].rows.first?.online == false)
  // A computer no longer on the account keeps its row, named as it was.
  #expect(model.recentSections[2].rows.first?.entry.name == "Old Mac")
}

@Test func proxyAppsAreReadFromTheirFolders() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("lh-scan-\(UUID().uuidString)")
  func make(_ folder: String, _ name: String, _ info: [String: Any]) throws {
    let contents = root.appendingPathComponent(folder).appendingPathComponent(name + ".app/Contents")
    try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
    try (info as NSDictionary).write(to: contents.appendingPathComponent("Info.plist"))
  }
  try make("innei-pc", "innei-pc", ["CFBundleIdentifier": "x.viewer", "LHRemoteDeviceId": "pc", "LHRemoteName": "innei-pc"])
  try make("innei-pc", "Calculator — innei-pc", ["CFBundleIdentifier": "x.calc", "LHRemoteDeviceId": "pc", "LHRemoteName": "innei-pc",
                                                  "LHRemoteBundleId": "Microsoft.WindowsCalculator", "CFBundleDisplayName": "Calculator — innei-pc"])
  try make("junk", "Other", ["CFBundleIdentifier": "x.other"])
  let found = ProxyAppScan.scan(root: root).sorted { $0.identifier < $1.identifier }
  #expect(found.map(\.identifier) == ["x.calc", "x.viewer"])
  #expect(found[0].appName == "Calculator")
  #expect(found[0].bundleId == "Microsoft.WindowsCalculator")
  #expect(found[1].bundleId == nil)
}

@Test func aComputerThatCannotStreamIsNotOpenable() {
  let model = build(devices: [device("cli", canStream: false), device("pc")],
                    recents: [RecentEntry(deviceId: "cli", name: "CLI", at: now)])
  #expect(model.defaultSelection == "pc")
  #expect(model.recentSections.first?.rows.first?.online == false)
}

@Test func eachComputerKeepsItsLastConnection() {
  let model = build(devices: [device("pc"), device("studio")])
  #expect(model.computers[0].lastConnection == LastConnection(route: "lan", rttMs: 1))
  #expect(model.computers[1].lastConnection == nil)
}
