import Foundation
import StreamProtocol

/// The iOS Simulators of this Mac, through `xcrun simctl` (sources/simulators.ts).
public enum Simulators {
  /// A cold boot measured about 19 s; a first boot after a runtime update takes much longer.
  static let bootTimeout: TimeInterval = 180

  /// Available iOS Simulators from `simctl list devices -j`, booted ones first.
  public static func parse(_ json: Data) -> [SimulatorEntry] {
    guard let root = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
          let devices = root["devices"] as? [String: Any] else { return [] }
    var entries: [SimulatorEntry] = []
    let pattern = try! NSRegularExpression(pattern: #"SimRuntime\.iOS-(\d+)-(\d+)(?:-|$)"#)
    for (runtimeId, list) in devices {
      let range = NSRange(runtimeId.startIndex..., in: runtimeId)
      guard let match = pattern.firstMatch(in: runtimeId, range: range), let list = list as? [[String: Any]],
            let major = Range(match.range(at: 1), in: runtimeId), let minor = Range(match.range(at: 2), in: runtimeId)
      else { continue }
      for device in list {
        guard device["isAvailable"] as? Bool == true, let udid = device["udid"] as? String, let name = device["name"] as? String
        else { continue }
        let state: SimulatorEntry.State = switch device["state"] as? String {
        case "Booted": .booted
        case "Booting": .booting
        default: .shutdown
        }
        entries.append(SimulatorEntry(name: name, runtime: "iOS \(runtimeId[major]).\(runtimeId[minor])", state: state, udid: udid))
      }
    }
    let order: [SimulatorEntry.State: Int] = [.booted: 0, .booting: 1, .shutdown: 2]
    return entries.sorted {
      order[$0.state]! != order[$1.state]! ? order[$0.state]! < order[$1.state]!
        : $0.name.localizedStandardCompare($1.name) == .orderedAscending
    }
  }

  /// The pid of a booted Simulator's launchd_sim, the root of every process inside it, from
  /// `ps -axo pid=,command=`: its command line names the device's data directory.
  public static func launchdSimPid(_ ps: String, udid: String) -> pid_t? {
    let marker = "/Devices/\(udid)/"
    for line in ps.split(separator: "\n") {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      guard let space = trimmed.firstIndex(of: " ") else { continue }
      let command = trimmed[space...].trimmingCharacters(in: .whitespaces)
      if command.hasPrefix("launchd_sim "), command.contains(marker) { return pid_t(trimmed[..<space]) }
    }
    return nil
  }

  /// Xcode's developer directory: DEVELOPER_DIR, else xcode-select's choice, else the usual place.
  public static func developerDir() -> String {
    if let dir = ProcessInfo.processInfo.environment["DEVELOPER_DIR"], !dir.isEmpty { return dir }
    if let out = try? Run.output("/usr/bin/xcode-select", ["-p"], timeout: 5) {
      let dir = String(decoding: out, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
      if !dir.isEmpty, !dir.hasPrefix("/Library/Developer/CommandLineTools") { return dir }
    }
    return "/Applications/Xcode.app/Contents/Developer"
  }

  static func simctl(_ arguments: [String], timeout: TimeInterval = 30) throws -> Data {
    try Run.output("/usr/bin/xcrun", ["simctl"] + arguments, environment: ["DEVELOPER_DIR": developerDir()], timeout: timeout)
  }

  public static func list() throws -> [SimulatorEntry] { parse(try simctl(["list", "devices", "-j"])) }

  /// Boots it headless (no Simulator.app window) and returns once it finished booting.
  public static func boot(_ udid: String) throws { _ = try simctl(["bootstatus", udid, "-b"], timeout: bootTimeout) }

  public static func rootPid(_ udid: String) -> pid_t? {
    guard let out = try? Run.output("/bin/ps", ["-axo", "pid=,command="]) else { return nil }
    return launchdSimPid(String(decoding: out, as: UTF8.self), udid: udid)
  }
}
