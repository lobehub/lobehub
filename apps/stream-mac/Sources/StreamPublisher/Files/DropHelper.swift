import CoreGraphics
import Foundation

/// lobehub-drop (packages/mac-media/tools/DropHelper.mm), beside the helper's executable: drops files
/// at a global point (top-left origin) as dragging them there with the mouse would.
public enum DropHelper {
  /// The tool in this app's bundle, when it has one.
  public static var bundled: URL? {
    guard let url = Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("lobehub-drop"),
          FileManager.default.isExecutableFile(atPath: url.path) else { return nil }
    return url
  }

  /// Its last line answers {"dropped": bool, "app": owner of the window under the point}, also when
  /// nothing took the files (exit 1); no answer (no Accessibility, a crash) counts as not dropped.
  public static func place(with tool: URL, files: [URL], at point: CGPoint, timeout: TimeInterval = 10) async -> DropOutcome {
    await withCheckedContinuation { done in
      DispatchQueue.global().async { done.resume(returning: run(tool, ["\(point.x)", "\(point.y)"] + files.map(\.path), timeout: timeout)) }
    }
  }

  private static func run(_ tool: URL, _ arguments: [String], timeout: TimeInterval) -> DropOutcome {
    let process = Process()
    process.executableURL = tool
    process.arguments = arguments
    let out = Pipe()
    process.standardOutput = out
    process.standardError = FileHandle.nullDevice
    process.standardInput = FileHandle.nullDevice
    let ended = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in ended.signal() }
    guard (try? process.run()) != nil else { return DropOutcome(dropped: false) }
    let output = out.fileHandleForReading.readDataToEndOfFile()
    if ended.wait(timeout: .now() + timeout) == .timedOut { process.terminate() }
    let last = String(decoding: output, as: UTF8.self).split(separator: "\n").last.map(String.init) ?? ""
    guard let answer = try? JSONSerialization.jsonObject(with: Data(last.utf8)) as? [String: Any] else { return DropOutcome(dropped: false) }
    let app = (answer["app"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    return DropOutcome(dropped: answer["dropped"] as? Bool == true, app: app)
  }
}
