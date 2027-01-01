import CoreGraphics
import Foundation
import StreamProtocol

/// A Dock swipe as a session event tap sees it: the Dock-control event (CGS type 30) the trackpad's
/// three or four finger swipe becomes, read from the fields InstantSpaceSwitcher
/// (github.com/jurplel/InstantSpaceSwitcher, MIT) found.
public struct DockSwipeEvent: Equatable, Sendable {
  public enum Phase: Int64, Sendable { case began = 1, changed = 2, ended = 4, cancelled = 8, mayBegin = 128 }
  public static let horizontal = 1, vertical = 2
  public var phase: Phase
  public var motion: Int
  public var progress, velocityX, velocityY: Double
  /// The trackpad's, not posted by an app.
  public var fromHardware: Bool

  public init(phase: Phase, motion: Int, progress: Double, velocityX: Double, velocityY: Double, fromHardware: Bool) {
    self.phase = phase; self.motion = motion; self.progress = progress
    self.velocityX = velocityX; self.velocityY = velocityY; self.fromHardware = fromHardware
  }

  static let subtype = CGEventField(rawValue: 55)!, hidType = CGEventField(rawValue: 110)!
  static let motionField = CGEventField(rawValue: 123)!, progressField = CGEventField(rawValue: 124)!
  static let velocityXField = CGEventField(rawValue: 129)!, velocityYField = CGEventField(rawValue: 130)!
  static let phaseField = CGEventField(rawValue: 132)!
  static let dockControl: Int64 = 30, gesture: Int64 = 29, dockSwipe: Int64 = 23

  /// nil for anything but a Dock swipe.
  init?(_ event: CGEvent) {
    guard event.getIntegerValueField(Self.subtype) == Self.dockControl,
          event.getIntegerValueField(Self.hidType) == Self.dockSwipe,
          let phase = Phase(rawValue: event.getIntegerValueField(Self.phaseField)) else { return nil }
    self.init(phase: phase, motion: Int(event.getIntegerValueField(Self.motionField)),
              progress: event.getDoubleValueField(Self.progressField),
              velocityX: event.getDoubleValueField(Self.velocityXField), velocityY: event.getDoubleValueField(Self.velocityYField),
              fromHardware: event.getIntegerValueField(.eventSourceUnixProcessID) == 0)
  }
}

/// Takes a swipe from this Mac's Dock for the other Mac. To the side, it follows the fingers there
/// (spaceSwipe, counted toward the space on the right, so either Mac's natural scrolling reads it its
/// own way); up and down open Mission Control and App Exposé, once a swipe.
public struct DockSwipeReader {
  public enum Verdict: Equatable, Sendable {
    case pass
    case swallow
    /// Through with its movement zeroed: macOS 27's Dock closes the gesture it began only on the real
    /// end, and does nothing with it.
    case passStill
  }

  public struct Reading: Equatable, Sendable {
    public var verdict: Verdict
    public var gesture: InputMessage.Gesture?
    public init(_ verdict: Verdict, _ gesture: InputMessage.Gesture? = nil) { self.verdict = verdict; self.gesture = gesture }
  }

  private let closesWithEnded: Bool
  private let natural: Bool
  private var tracking: Int?
  private var fired = false

  public init(closesWithEnded: Bool = ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 27,
              natural: Bool = UserDefaults.standard.object(forKey: "com.apple.swipescrolldirection") as? Bool ?? true) {
    self.closesWithEnded = closesWithEnded
    self.natural = natural
  }

  public mutating func read(_ event: DockSwipeEvent) -> Reading {
    if event.phase == .began {
      guard event.fromHardware, [DockSwipeEvent.horizontal, DockSwipeEvent.vertical].contains(event.motion) else {
        tracking = nil
        return .init(.pass)
      }
      tracking = event.motion
      fired = false
      return .init(.swallow, event.motion == DockSwipeEvent.horizontal ? swipe(.began, event.progress) : nil)
    }
    guard let motion = tracking else { return .init(.pass) }
    let horizontal = motion == DockSwipeEvent.horizontal
    switch event.phase {
    case .changed:
      return .init(.swallow, horizontal ? swipe(.changed, event.progress) : fire(event.progress))
    case .ended:
      tracking = nil
      let gesture = horizontal ? swipe(.ended, event.progress, velocity: event.velocityX) : fire(event.velocityY)
      return .init(closesWithEnded ? .passStill : .swallow, gesture)
    case .cancelled:
      tracking = nil
      return .init(.swallow, horizontal ? swipe(.cancelled, event.progress) : nil)
    default:
      return .init(.swallow)
    }
  }

  /// The gesture event the Dock wants beside each Dock-control one.
  public func companion() -> Verdict { tracking == nil ? .pass : .swallow }

  /// The Dock counts in the fingers' direction; natural scrolling turns it around.
  private func toward(_ value: Double) -> Double { natural ? -value : value }

  private func swipe(_ phase: InputMessage.Gesture.Phase, _ progress: Double, velocity: Double? = nil) -> InputMessage.Gesture {
    InputMessage.Gesture(kind: .spaceSwipe, phase: phase, value: toward(progress), velocity: velocity.map(toward), x: 0.5, y: 0.5)
  }

  private mutating func fire(_ value: Double) -> InputMessage.Gesture? {
    guard !fired, value != 0 else { return nil }
    fired = true
    return InputMessage.Gesture(kind: value < 0 ? .missionControl : .appExpose, x: 0.5, y: 0.5)
  }

  /// What the tap does with a CGS Dock event (type 29 or 30): its verdict, with the event changed
  /// for passStill, and the gesture it stood for.
  mutating func handle(_ event: CGEvent) -> (Unmanaged<CGEvent>?, InputMessage.Gesture?) {
    let subtype = event.getIntegerValueField(DockSwipeEvent.subtype)
    if subtype == DockSwipeEvent.gesture {
      return (companion() == .pass ? Unmanaged.passUnretained(event) : nil, nil)
    }
    guard let swipe = DockSwipeEvent(event) else { return (Unmanaged.passUnretained(event), nil) }
    let reading = read(swipe)
    Self.log(swipe, reading)
    switch reading.verdict {
    case .pass: return (Unmanaged.passUnretained(event), reading.gesture)
    case .swallow: return (nil, reading.gesture)
    case .passStill:
      for field in [DockSwipeEvent.progressField, DockSwipeEvent.velocityXField, DockSwipeEvent.velocityYField] {
        event.setDoubleValueField(field, value: 0)
      }
      return (Unmanaged.passUnretained(event), reading.gesture)
    }
  }

  /// LOBEHUB_DOCK_SWIPE_LOG=1: each swipe event on stderr, to see what a trackpad sends.
  private static let logs = ProcessInfo.processInfo.environment["LOBEHUB_DOCK_SWIPE_LOG"] == "1"
  private static func log(_ swipe: DockSwipeEvent, _ reading: Reading) {
    guard logs else { return }
    FileHandle.standardError.write(Data(("dock swipe \(swipe.phase) motion=\(swipe.motion) progress=\(swipe.progress) "
      + "vx=\(swipe.velocityX) vy=\(swipe.velocityY) hw=\(swipe.fromHardware) -> \(reading.verdict) \(reading.gesture.map { "\($0.kind.rawValue) \($0.phase?.rawValue ?? "") \($0.value ?? 0)" } ?? "")\n").utf8))
  }
}
