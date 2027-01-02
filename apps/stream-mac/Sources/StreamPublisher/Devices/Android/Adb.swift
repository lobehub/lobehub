import Foundation
import StreamProtocol

/// The user's own adb (sources/android/adb.ts): not bundled, Google's SDK license does not allow it.
public enum Adb {
  /// Where a copy lives: $ADB, an Android SDK ($ANDROID_HOME, Android Studio's default), Homebrew, PATH.
  public static func candidates(environment: [String: String] = ProcessInfo.processInfo.environment,
                         home: String = NSHomeDirectory()) -> [String] {
    let roots = [environment["ANDROID_HOME"], environment["ANDROID_SDK_ROOT"], home + "/Library/Android/sdk"]
    var list = [environment["ADB"]] + roots.map { $0.map { $0 + "/platform-tools/adb" } }
    list += ["/opt/homebrew/bin/adb", "/usr/local/bin/adb"]
    list += (environment["PATH"] ?? "").split(separator: ":").map { "\($0)/adb" }
    var seen = Set<String>()
    return list.compactMap { $0 }.filter { !$0.isEmpty && seen.insert($0).inserted }
  }

  public static func find(_ candidates: [String] = candidates()) -> String? {
    candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
  }

  /// Phones from `adb devices -l`, usable ones first; other states (recovery, sideload …) left out.
  public static func parseDevices(_ output: String) -> [AndroidEntry] {
    var entries: [AndroidEntry] = []
    for line in output.split(separator: "\n") {
      let parts = line.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
      guard parts.count >= 2, parts[0] != "List", !parts[0].hasPrefix("*"),
            let state = AndroidEntry.State(rawValue: parts[1]) else { continue }
      let model = parts.dropFirst(2).first { $0.hasPrefix("model:") }.map { String($0.dropFirst(6)).replacingOccurrences(of: "_", with: " ") }
      entries.append(AndroidEntry(model: model ?? parts[0], serial: parts[0], state: state))
    }
    return entries.sorted {
      ($0.state == .device) != ($1.state == .device) ? $0.state == .device
        : $0.model.localizedStandardCompare($1.model) == .orderedAscending
    }
  }

  public static func devices(_ adb: String) throws -> [AndroidEntry] {
    parseDevices(String(decoding: try Run.output(adb, ["devices", "-l"], timeout: 10), as: UTF8.self))
  }

  /// `adb -s <serial> <arguments>`'s output.
  static func run(_ adb: String, serial: String, _ arguments: [String], timeout: TimeInterval = 30) throws -> String {
    String(decoding: try Run.output(adb, ["-s", serial] + arguments, timeout: timeout), as: UTF8.self)
  }
}
