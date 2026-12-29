import ApplicationServices
import CoreGraphics
import Foundation
import IOKit.hid

/// What this Mac has allowed LobeHub for streaming. macOS keeps a running process's first answer
/// for Screen Recording and Input Monitoring, so a live answer comes from a new process: this
/// helper's executable run with `--check-permissions`.
public struct HostPermissions: Codable, Equatable, Sendable {
  public var screen: Bool
  public var accessibility: Bool
  public var inputMonitoring: Bool

  public init(screen: Bool, accessibility: Bool, inputMonitoring: Bool) {
    self.screen = screen; self.accessibility = accessibility; self.inputMonitoring = inputMonitoring
  }

  /// As this process sees them.
  public static func here() -> HostPermissions {
    HostPermissions(screen: CGPreflightScreenCaptureAccess(), accessibility: AXIsProcessTrusted(),
                    inputMonitoring: IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeGranted)
  }

  /// The child's answer: one line of JSON.
  public var line: Data { ((try? JSONEncoder().encode(self)) ?? Data()) + Data("\n".utf8) }

  public init?(line: Data) {
    guard let decoded = try? JSONDecoder().decode(HostPermissions.self, from: line) else { return nil }
    self = decoded
  }

  /// As a new process of `executable` sees them now; nil when it did not answer.
  public static func fresh(executable: URL) -> HostPermissions? {
    let process = Process()
    let output = Pipe()
    process.executableURL = executable
    process.arguments = ["--check-permissions"]
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return nil }
    let line = output.fileHandleForReading.availableLine(timeout: 3)
    if process.isRunning { process.terminate() }
    return HostPermissions(line: line)
  }

  /// The child's side.
  public static func answerCheck() -> Never {
    FileHandle.standardOutput.write(here().line)
    exit(0)
  }
}

/// The rows of the permissions window: what viewing this Mac needs, then what makes it better.
public enum HostChecklist {
  public enum State: Equatable, Sendable {
    case allowed
    case missing
    /// macOS offers no way to ask (Local Network): nothing has been refused so far.
    case unknown
  }

  public struct Row: Equatable, Sendable {
    /// `screen`, `accessibility`, `inputMonitoring` or `localNetwork`: also what the app guides to.
    public var permission: String
    public var required: Bool
    public var state: State
  }

  public static func rows(_ permissions: HostPermissions, localNetworkDenied: Bool) -> [Row] {
    func state(_ allowed: Bool) -> State { allowed ? .allowed : .missing }
    return [
      Row(permission: "screen", required: true, state: state(permissions.screen)),
      Row(permission: "accessibility", required: true, state: state(permissions.accessibility)),
      Row(permission: "inputMonitoring", required: false, state: state(permissions.inputMonitoring)),
      Row(permission: "localNetwork", required: false, state: localNetworkDenied ? .missing : .unknown),
    ]
  }

  /// Another Mac can view and control this one.
  public static func ready(_ rows: [Row]) -> Bool { rows.allSatisfy { !$0.required || $0.state == .allowed } }
}
