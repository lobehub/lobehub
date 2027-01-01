/// What a failed Remote Desktop sign-in tells the person, from FreeRDP's connect error
/// (ERRCONNECT_*, in its connect class 0x0002xxxx).
enum RdpFailure: Equatable {
  /// Windows checked the password and refused it.
  case password
  /// The account is locked, disabled, expired or not allowed to sign in remotely.
  case account
  /// The PC's certificate was not trusted.
  case certificate
  /// Anything else, named by FreeRDP's error for a report.
  case other(String)

  static func from(code: UInt32, name: String) -> RdpFailure {
    guard code >> 16 == 0x0002 else { return .other(name) }
    switch code & 0xFFFF {
    case 0x14, 0x15, 0x1B: return .password
    case 0x0A, 0x0E, 0x0F, 0x12, 0x13, 0x16, 0x17, 0x18, 0x19, 0x1A: return .account
    case 0x08: return .certificate
    default: return .other(name)
    }
  }
}
