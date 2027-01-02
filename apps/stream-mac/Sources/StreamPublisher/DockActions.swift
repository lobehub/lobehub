import AppKit
import CoreGraphics
import Foundation
import StreamProtocol

/// What a viewer's Dock swipe stands for, done on this Mac: a swipe between spaces is posted as the
/// swipe this Mac's Dock would get from its trackpad, step by step, so the Dock slides with it;
/// Mission Control and App Exposé are the Mission Control app, opened. How to post the swipe is
/// InstantSpaceSwitcher's (github.com/jurplel/InstantSpaceSwitcher, MIT): macOS 27's Dock reads it
/// from an IOHID payload appended to the event's data, older ones from the event's fields.
enum DockActions {
  private static let queue = DispatchQueue(label: "lobehub.stream.dock-actions")
  private static var modern: Bool { ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 27 }

  static func perform(_ gesture: InputMessage.Gesture) {
    let log = ProcessInfo.processInfo.environment["LOBEHUB_DOCK_SWIPE_LOG"] == "1"
    if log {
      FileHandle.standardError.write(Data("dock action \(gesture.kind) \(gesture.phase?.rawValue ?? "") \(gesture.value ?? 0) \(gesture.velocity ?? 0)\n".utf8))
    }
    switch gesture.kind {
    case .spaceSwipe:
      let natural = naturalScrolling
      let phase: Int64
      var velocity = gesture.velocity ?? 0
      switch gesture.phase {
      case .began: phase = 1
      case .changed: phase = 2
      case .ended: phase = 4
      // Ended where it stands, without a fling: the Dock springs back.
      case .cancelled: phase = 4; velocity = 0
      case nil: return
      }
      post(events(phase: phase, progress: raw(gesture.value ?? 0, natural: natural), velocity: raw(velocity, natural: natural), modern: modern))
    case .spaceLeft, .spaceRight:
      let natural = naturalScrolling, modern = modern
      for step in ramp(toTheRight: gesture.kind == .spaceRight) {
        queue.asyncAfter(deadline: .now() + step.delay) {
          post(events(phase: step.phase, progress: raw(step.progress, natural: natural), velocity: raw(step.velocity, natural: natural), modern: modern))
        }
      }
    case .missionControl, .appExpose:
      let configuration = NSWorkspace.OpenConfiguration()
      configuration.activates = false
      // "2": the front app's windows.
      configuration.arguments = gesture.kind == .appExpose ? ["2"] : []
      NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: "/System/Applications/Mission Control.app"),
                                         configuration: configuration)
    default:
      break
    }
  }

  private static func post(_ events: [CGEvent]?) { for event in events ?? [] { event.post(tap: .cgSessionEventTap) } }

  /// The Dock counts in the fingers' direction, which natural scrolling turns around; the viewer's
  /// count is toward the space on the right.
  static func raw(_ value: Double, natural: Bool) -> Double { natural ? -value : value }

  /// The menu's switch: one swipe whose fingers go half a space in 0.2 s and fling on, so the Dock
  /// slides to the next space as it does under the fingers. Toward the right, seconds from now.
  static func ramp(toTheRight right: Bool) -> [(delay: Double, phase: Int64, progress: Double, velocity: Double)] {
    let sign: Double = right ? 1 : -1, steps = 12
    var out: [(delay: Double, phase: Int64, progress: Double, velocity: Double)] = [(0, 1, sign * 0.01, 0)]
    for i in 1...steps { out.append((Double(i) * 0.016, 2, sign * 0.6 * Double(i) / Double(steps), 0)) }
    out.append((Double(steps + 1) * 0.016, 4, sign * 0.6, sign * 3))
    return out
  }

  private static let subtype = field(55), hidType = field(110), motion = field(123), progress = field(124)
  private static let positionX = field(125), positionY = field(126), velocityX = field(129), velocityY = field(130)
  private static let phase = field(132), phaseAlias = field(134), zoomDeltaY = field(138), sourceAlias = field(169)
  private static let swipeMask = field(115)
  private static func field(_ raw: UInt32) -> CGEventField { CGEventField(rawValue: raw)! }

  /// System Settings' natural scrolling, which the Dock reads a swipe's direction through.
  static var naturalScrolling: Bool {
    UserDefaults.standard.object(forKey: "com.apple.swipescrolldirection") as? Bool ?? true
  }

  /// One step of a swipe as the Dock reads it: macOS 27's from an IOHID payload, with the gesture event
  /// it wants beside it; older ones from the fields. nil if macOS would not build them.
  static func events(phase: Int64, progress value: Double, velocity: Double, modern: Bool) -> [CGEvent]? {
    guard let event = CGEvent(source: nil) else { return nil }
    event.setIntegerValueField(subtype, value: 30)
    event.setIntegerValueField(hidType, value: 23)
    event.setIntegerValueField(Self.phase, value: phase)
    event.setIntegerValueField(motion, value: 1)
    event.setDoubleValueField(progress, value: value)
    guard modern else {
      event.setDoubleValueField(velocityX, value: velocity)
      event.setDoubleValueField(velocityY, value: velocity)
      return [event]
    }
    // Fields a real trackpad swipe carries (from FasterSwiper's traces, by way of InstantSpaceSwitcher).
    event.setIntegerValueField(phaseAlias, value: phase)
    event.setDoubleValueField(zoomDeltaY, value: 3)
    event.setDoubleValueField(sourceAlias, value: Double(mach_absolute_time()))
    event.setDoubleValueField(positionX, value: 0.1)
    if velocity != 0 { event.setDoubleValueField(velocityX, value: velocity) }
    guard let withPayload = augmented(event), let companion = CGEvent(source: nil) else { return nil }
    companion.setIntegerValueField(subtype, value: 29)
    return [withPayload, companion]
  }

  /// The event with the IOHID fluid-touch-gesture payload the Dock reads on macOS 27, appended to its
  /// serialized data under field 4205.
  private static func augmented(_ event: CGEvent) -> CGEvent? {
    guard let data = event.data as Data?, data.count >= 4, data.prefix(4) == Data([0, 0, 0, 2]) else { return nil }
    let phase = event.getIntegerValueField(Self.phase)
    let vx = event.getDoubleValueField(velocityX), vy = event.getDoubleValueField(velocityY)
    let withVelocity = vx != 0 || vy != 0 || phase == 4
    var payload = Data()
    func put<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { payload.append(contentsOf: $0) } }
    func fixed(_ value: Double) -> Int32 {
      let f = Int32(clamping: Int64(value * 65536))
      return f == 0 && value != 0 ? (value > 0 ? 1 : -1) : f
    }
    // Queue element header: timestamp, sender, options, attribute length, event count.
    put(event.timestamp != 0 ? event.timestamp : mach_absolute_time()); put(UInt64(0)); put(UInt32(0)); put(UInt32(0))
    put(UInt32(withVelocity ? 2 : 1))
    // Fluid touch gesture (type 23): base, position, swipe mask, motion, flavor (3: the Dock's), progress.
    put(UInt32(40)); put(UInt32(23)); put(UInt32(UInt32(phase & 0xFF) << 24)); payload.append(contentsOf: [0, 0, 0, 0])
    put(fixed(event.getDoubleValueField(positionX))); put(fixed(event.getDoubleValueField(positionY))); put(Int32(0))
    put(UInt32(truncatingIfNeeded: event.getIntegerValueField(swipeMask)))
    put(UInt16(truncatingIfNeeded: event.getIntegerValueField(motion))); put(UInt16(3))
    put(fixed(event.getDoubleValueField(progress)))
    if withVelocity {
      // Velocity (type 9), one level down.
      put(UInt32(28)); put(UInt32(9)); put(UInt32(0)); payload.append(contentsOf: [1, 0, 0, 0])
      put(fixed(vx)); put(fixed(vy)); put(Int32(0))
    }
    var bytes = data
    let count = payload.count
    bytes.append(contentsOf: [UInt8((count >> 8) & 0xFF), UInt8(count & 0xFF), UInt8((4205 >> 8) & 0xFF), UInt8(4205 & 0xFF)])
    bytes.append(payload)
    return CGEvent(withDataAllocator: nil, data: bytes as CFData)
  }
}
