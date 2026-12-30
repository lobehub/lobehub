import CoreGraphics
import Foundation
import MacMediaFacade
import StreamProtocol

/// Input for a source that is not this Mac's desktop: a Simulator or a phone.
protocol DeviceInput: AnyObject, Sendable {
  func apply(_ message: InputMessage)
  /// A foldable's hinge, 0 (closed) to 180 degrees.
  func hinge(_ degrees: Double)
  func close()
}

/// What a viewer's input becomes on a Simulator (host/simulatorInputBridge.ts): touches go to the
/// display the picture shows (a foldable's inner one is held upright there but shown on its side),
/// hardware buttons and keys to the HID service. Mouse input has no Simulator meaning.
enum SimulatorCommands {
  enum Command: Equatable {
    case touch(phase: Int, points: [CGPoint], screenId: UInt32)
    case button(usage: UInt16, down: Bool)
    case key(usage: UInt16, down: Bool)
  }

  struct Panel: Equatable, Sendable {
    var screenId: UInt32 = 0
    var sideways = false
  }

  static func commands(for message: InputMessage, panel: Panel) -> [Command] {
    switch message {
    case let .touch(touch):
      let phase = switch touch.phase { case .down: 0; case .move: 1; case .up: 2 }
      let points = touch.points.map { point in
        panel.sideways ? CGPoint(x: point.y, y: 1 - point.x) : CGPoint(x: point.x, y: point.y)
      }
      return [.touch(phase: phase, points: points, screenId: panel.screenId)]
    case let .button(button):
      return HidUsages.simulatorButton(button.name).map { [.button(usage: $0, down: button.phase == .down)] } ?? []
    case let .key(key):
      return HidUsages.usage(for: key.code).map { [.key(usage: $0, down: key.phase == .down)] } ?? []
    default:
      return []
    }
  }
}

/// A booted Simulator's HID service, fed by SimulatorCommands.
final class SimulatorInput: DeviceInput, @unchecked Sendable {
  private let hid: LHSimulatorInput
  private let lock = NSLock()
  private var panel = SimulatorCommands.Panel()

  init(udid: String, developerDir: String, onError: @escaping @Sendable (String) -> Void) throws {
    hid = try LHSimulatorInput(udid: udid, developerDir: developerDir) { event in
      if event["type"] as? String == "hid-error" { onError(event["message"] as? String ?? "Simulator input failed") }
    }
  }

  func show(_ next: SimulatorCommands.Panel) { lock.withLock { panel = next } }

  func apply(_ message: InputMessage) {
    for command in SimulatorCommands.commands(for: message, panel: lock.withLock { panel }) {
      switch command {
      case let .touch(phase, points, screenId):
        hid.touchPhase(phase, points: points.map { NSValue(point: $0) }, screenId: screenId)
      case let .button(usage, down): hid.buttonUsage(usage, down: down)
      case let .key(usage, down): hid.key(usage, down: down)
      }
    }
  }

  func hinge(_ degrees: Double) { hid.hinge(min(180, max(0, degrees))) }
  func close() { hid.close() }
}

/// A Simulator's own pasteboard, never the Mac's: what `simctl pbcopy` and `pbpaste` reach. They
/// carry text only, so an image is refused with a message saying where it can go.
struct SimulatorClipboard: ClipboardBackend {
  var udid: String

  func read() throws -> ClipboardContent? {
    let bytes = try Simulators.simctl(["pbpaste", udid])
    return bytes.isEmpty ? nil : ClipboardContent(bytes: bytes, mime: .text)
  }

  func write(_ content: ClipboardContent) throws {
    guard content.mime == .text else {
      throw Run.Failure(description: "A Simulator takes text only; images can be pasted on the desktop.")
    }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("lh-pb-\(UUID().uuidString)")
    try content.bytes.write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    // simctl reads the text from its standard input.
    _ = try Run.output("/bin/sh", ["-c", "exec /usr/bin/xcrun simctl pbcopy \"$0\" < \"$1\"", udid, file.path],
                       environment: ["DEVELOPER_DIR": Simulators.developerDir()])
  }
}
