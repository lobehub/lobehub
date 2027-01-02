import Foundation

/// What a connection that showed the desktop and ended on its own gets next.
enum RdpRecovery: Equatable {
  case none
  /// Its RDP-UDP tunnel broke down, which ends the connection whole (FreeRDP does that): one more,
  /// over TCP only for the rest of the session.
  case overTcp
  /// Windows' display driver for the session (RdpIdd) crashed and Windows closed the stack: one more,
  /// at the window's size, back into the same Windows session.
  case resume

  /// FreeRDP's error for ERRINFO_CLOSE_STACK_ON_DRIVER_FAILURE. Seen after Display Control resizes
  /// in Sharp mode, over TCP and RDP-UDP alike; which resize sets it off varies.
  static let driverFailure: UInt32 = 0x0001_0011
  /// More within a minute means Windows keeps failing: the person gets the stream back instead.
  static let resumesPerMinute = 2

  static func after(endedByUdp: Bool, failure: UInt32, shown: Bool, cancelled: Bool, resumes: [Date], now: Date) -> RdpRecovery {
    guard shown, !cancelled else { return .none }
    if endedByUdp { return .overTcp }
    guard failure == driverFailure else { return .none }
    return resumes.filter { now.timeIntervalSince($0) < 60 }.count < resumesPerMinute ? .resume : .none
  }
}
