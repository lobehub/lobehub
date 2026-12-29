import Foundation
import Security

/// Who may speak for the app on the helper's socket. The helper holds Screen Recording and
/// Accessibility for LobeHub, so a process that is not LobeHub must not steer it: a signed helper
/// admits only code signed by its own team. A helper without a team (a development build, ad-hoc
/// signed) cannot tell the app from anything else of the same user and admits anyone.
public enum PeerCheck: Equatable, Sendable {
  case anyone
  case team(String)

  /// From this process's own signature.
  public static func forThisProcess() -> PeerCheck {
    var me: SecCode?
    guard SecCodeCopySelf([], &me) == errSecSuccess, let me else { return .anyone }
    var staticCode: SecStaticCode?
    guard SecCodeCopyStaticCode(me, [], &staticCode) == errSecSuccess, let staticCode else { return .anyone }
    var info: CFDictionary?
    guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
          let team = (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String else { return .anyone }
    return .team(team)
  }

  /// Whether the process at the other end of the connected unix socket `fd` passes: signed by the
  /// team, or one of `cdhashes` (the ad-hoc proxy apps this helper made).
  public func allows(socket fd: Int32, cdhashes: [String] = []) -> Bool {
    guard case let .team(team) = self else { return true }
    var token = audit_token_t()
    var length = socklen_t(MemoryLayout<audit_token_t>.size)
    guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) == 0 else { return false }
    let tokenData = withUnsafeBytes(of: &token) { Data($0) }
    var code: SecCode?
    guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: tokenData] as CFDictionary, [], &code) == errSecSuccess,
          let code else { return false }
    var requirement: SecRequirement?
    let text = ([team.isEmpty ? nil : "(anchor apple generic and certificate leaf[subject.OU] = \"\(team)\")"] + cdhashes.map { "cdhash H\"\($0)\"" })
      .compactMap { $0 }.joined(separator: " or ")
    guard !text.isEmpty else { return false }
    guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement else { return false }
    return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
  }
}
