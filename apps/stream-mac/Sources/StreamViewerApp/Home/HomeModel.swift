import Foundation
import StreamLink

/// One app of a computer the home page offers: its viewer app here, and whether that runs.
public struct HomeApp: Equatable, Sendable {
  public var name: String
  public var bundleId: String
  public var url: URL
  public var running: Bool
}

public struct HomeComputer: Equatable, Sendable {
  public var device: HomeDevice
  /// Its last picture, when a viewer here ever showed it.
  public var thumbnail: URL?
  /// Its apps that have a viewer app here, last used first.
  public var apps: [HomeApp]
  /// High Performance (RDP) is a Windows PC's.
  public var highPerformance: Bool
  /// How it was reached the last time it was shown here.
  public var lastConnection: LastConnection?
}

public struct RecentRow: Equatable, Sendable {
  public var entry: RecentEntry
  /// Whether the computer is on the account and can be opened now.
  public var online: Bool
}

public enum RecentDay: Equatable, Sendable { case today, yesterday, earlier }

public struct RecentSection: Equatable, Sendable {
  public var day: RecentDay
  public var rows: [RecentRow]
}

/// What LobeHub Remote's home page shows, from the helper's list and what this Mac keeps.
public struct HomeModel: Equatable, Sendable {
  public enum State: Equatable, Sendable { case loading, signedOut, empty, ready }

  public var state: State
  /// Online first, then most recently seen (the helper's order).
  public var computers: [HomeComputer]
  public var recentSections: [RecentSection]

  public init(devices: [HomeDevice]?, signedIn: Bool?, apps: [ProxyAppInfo], running: Set<String>, recents: [RecentEntry],
              thumbnail: (String) -> URL?, connection: (String) -> LastConnection? = { _ in nil }, now: Date = Date(),
              calendar: Calendar = .current) {
    let devices = devices ?? []
    state = switch signedIn {
    case nil: .loading
    case false?: .signedOut
    case true?: devices.isEmpty ? .empty : .ready
    }
    let lastUse = Dictionary(recents.compactMap { entry in entry.bundleId.map { ("\(entry.deviceId)|\($0)", entry.at) } },
                             uniquingKeysWith: max)
    computers = devices.map { device in
      let own = apps.filter { $0.deviceId == device.id && $0.bundleId != nil }.compactMap { app -> (HomeApp, Date?)? in
        guard let bundleId = app.bundleId else { return nil }
        let entry = HomeApp(name: app.appName ?? bundleId, bundleId: bundleId, url: app.url, running: running.contains(app.identifier))
        return (entry, lastUse["\(device.id)|\(bundleId)"])
      }
      let sorted = own.sorted { a, b in
        if a.1 != b.1 { return (a.1 ?? .distantPast) > (b.1 ?? .distantPast) }
        return a.0.name.localizedStandardCompare(b.0.name) == .orderedAscending
      }
      return HomeComputer(device: device, thumbnail: thumbnail(device.id), apps: sorted.map(\.0), highPerformance: device.platform == "win32",
                          lastConnection: connection(device.id))
    }
    let online = Set(devices.filter(\.canStream).map(\.id))
    var sections: [RecentSection] = []
    for entry in recents.sorted(by: { $0.at > $1.at }) {
      let day: RecentDay = calendar.isDate(entry.at, inSameDayAs: now) ? .today
        : calendar.isDate(entry.at, inSameDayAs: calendar.date(byAdding: .day, value: -1, to: now) ?? now) ? .yesterday : .earlier
      let row = RecentRow(entry: entry, online: online.contains(entry.deviceId))
      if sections.last?.day == day { sections[sections.count - 1].rows.append(row) } else { sections.append(RecentSection(day: day, rows: [row])) }
    }
    recentSections = sections
  }

  /// The computer shown first: the first that can be opened, else the first.
  public var defaultSelection: String? { (computers.first { $0.device.canStream } ?? computers.first)?.device.id }
}
