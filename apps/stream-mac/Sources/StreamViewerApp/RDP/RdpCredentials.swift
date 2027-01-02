import Foundation
import Security

/// The Windows sign-in for high-performance mode, kept per PC in the login Keychain once it worked,
/// so the sheet comes filled the next time. Nothing is kept for a sign-in that never showed a picture.
struct RdpCredentials {
  struct Saved: Codable, Equatable {
    var account: String
    var password: String
  }

  static let standard = RdpCredentials(service: "LobeHub Remote Desktop")
  let service: String

  private func query(_ device: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: device]
  }

  func saved(device: String) -> Saved? {
    var search = query(device)
    search[kSecReturnData as String] = true
    search[kSecMatchLimit as String] = kSecMatchLimitOne
    var found: CFTypeRef?
    guard SecItemCopyMatching(search as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return try? JSONDecoder().decode(Saved.self, from: data)
  }

  func save(_ saved: Saved, device: String) {
    guard let data = try? JSONEncoder().encode(saved) else { return }
    let update = [kSecValueData as String: data, kSecAttrLabel as String: "\(service) (\(saved.account))"] as [String: Any]
    if SecItemUpdate(query(device) as CFDictionary, update as CFDictionary) == errSecItemNotFound {
      SecItemAdd(query(device).merging(update) { $1 } as CFDictionary, nil)
    }
  }

  func forget(device: String) {
    SecItemDelete(query(device) as CFDictionary)
  }

  /// What the sheet starts with: the sign-in Windows accepted last time (only those are kept, see
  /// RemoteWindow+Rdp), which may be an account of its own for Remote Desktop; else the account the
  /// PC names, with no password.
  static func filled(saved: Saved?, offered: String?) -> Saved {
    saved ?? Saved(account: offered ?? "", password: "")
  }
}
