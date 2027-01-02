import CryptoKit
import Foundation
import Security

// ML-DSA-65 and ML-KEM-768 in the Secure Enclave, which only Swift can use. Such a key is not a keychain key:
// what there is to keep is `dataRepresentation`, a block that only the Secure Enclave that made it
// can read. DeviceKeyMac.mm keeps it in the keychain.
//
// What these functions return is a retained object, or null. Without an error, null means that this
// Mac has no such keys: before macOS 26, without a Secure Enclave, or built with an older SDK.

private func retained(_ data: Data) -> UnsafeMutableRawPointer {
  Unmanaged.passRetained(data as NSData).toOpaque()
}

private func attempt(
  _ error: UnsafeMutablePointer<UnsafeMutableRawPointer?>,
  _ work: () throws -> Data
) -> UnsafeMutableRawPointer? {
  do {
    return retained(try work())
  } catch let cause {
    error.pointee = Unmanaged.passRetained(cause as NSError).toOpaque()
    return nil
  }
}

/// As for the P-256 keys: usable in the background while the screen is locked.
private func backgroundAccess() throws -> SecAccessControl {
  var failure: Unmanaged<CFError>?
  guard
    let access = SecAccessControlCreateWithFlags(
      nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, &failure)
  else { throw failure!.takeRetainedValue() as Error }
  return access
}

/// Returns the block, and sets `publicKey` to the 1952 bytes of the public key.
@_cdecl("lobehub_ml_dsa_create")
public func createMLDSAKey(
  _ publicKey: UnsafeMutablePointer<UnsafeMutableRawPointer?>,
  _ error: UnsafeMutablePointer<UnsafeMutableRawPointer?>
) -> UnsafeMutableRawPointer? {
  // Swift 6.2 comes with the SDK of macOS 26.
  #if compiler(>=6.2)
    guard #available(macOS 26.0, *), SecureEnclave.isAvailable else { return nil }
    return attempt(error) {
      let key = try SecureEnclave.MLDSA65.PrivateKey(accessControl: try backgroundAccess())
      publicKey.pointee = retained(key.publicKey.rawRepresentation)
      return key.dataRepresentation
    }
  #else
    return nil
  #endif
}

/// Returns the signature of `message`, 3309 bytes, by the key in `block`.
@_cdecl("lobehub_ml_dsa_sign")
public func signMLDSA(
  _ block: UnsafeRawPointer, _ blockLength: Int,
  _ message: UnsafeRawPointer, _ messageLength: Int,
  _ error: UnsafeMutablePointer<UnsafeMutableRawPointer?>
) -> UnsafeMutableRawPointer? {
  #if compiler(>=6.2)
    guard #available(macOS 26.0, *), SecureEnclave.isAvailable else { return nil }
    return attempt(error) {
      let key = try SecureEnclave.MLDSA65.PrivateKey(
        dataRepresentation: Data(bytes: block, count: blockLength))
      return try key.signature(for: Data(bytes: message, count: messageLength))
    }
  #else
    return nil
  #endif
}

/// Returns the block, and sets `publicKey` to the 1184 bytes of the public key.
@_cdecl("lobehub_ml_kem_create")
public func createMLKEMKey(
  _ publicKey: UnsafeMutablePointer<UnsafeMutableRawPointer?>,
  _ error: UnsafeMutablePointer<UnsafeMutableRawPointer?>
) -> UnsafeMutableRawPointer? {
  #if compiler(>=6.2)
    guard #available(macOS 26.0, *), SecureEnclave.isAvailable else { return nil }
    return attempt(error) {
      let key = try SecureEnclave.MLKEM768.PrivateKey(accessControl: try backgroundAccess())
      publicKey.pointee = retained(key.publicKey.rawRepresentation)
      return key.dataRepresentation
    }
  #else
    return nil
  #endif
}

/// Returns the 32 bytes that were encapsulated for the key in `block`.
@_cdecl("lobehub_ml_kem_decapsulate")
public func decapsulateMLKEM(
  _ block: UnsafeRawPointer, _ blockLength: Int,
  _ ciphertext: UnsafeRawPointer, _ ciphertextLength: Int,
  _ error: UnsafeMutablePointer<UnsafeMutableRawPointer?>
) -> UnsafeMutableRawPointer? {
  #if compiler(>=6.2)
    guard #available(macOS 26.0, *), SecureEnclave.isAvailable else { return nil }
    return attempt(error) {
      let key = try SecureEnclave.MLKEM768.PrivateKey(
        dataRepresentation: Data(bytes: block, count: blockLength))
      let secret = try key.decapsulate(Data(bytes: ciphertext, count: ciphertextLength))
      return secret.withUnsafeBytes { Data($0) }
    }
  #else
    return nil
  #endif
}
