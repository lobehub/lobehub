import CryptoKit
import Foundation

// Compiled by smoke.mjs together with native/MLDSA.swift. Prints, for a key in the Secure Enclave
// and one in software: a name, then the public key and the signature of the message in base64, or
// the reason why there are none. No part needs a signed app.

func printed(_ name: String, _ parts: [String]) { print(([name] + parts).joined(separator: " ")) }

func take(_ pointer: UnsafeMutableRawPointer) -> Data {
  Unmanaged<NSData>.fromOpaque(pointer).takeRetainedValue() as Data
}

@main struct Smoke {
  static func main() throws {
    let message = Data(base64Encoded: CommandLine.arguments[1])!
    #if compiler(>=6.2)
      if #available(macOS 26.0, *) {
        let software = try MLDSA65.PrivateKey()
        printed(
          "software",
          [
            software.publicKey.rawRepresentation.base64EncodedString(),
            try software.signature(for: message).base64EncodedString(),
          ])
        enclave(message)
      } else {
        printed("old-system", [])
      }
    #else
      printed("old-sdk", [])
    #endif
  }

  static func enclave(_ message: Data) {
    var publicKey: UnsafeMutableRawPointer?
    var error: UnsafeMutableRawPointer?
    func failed() {
      let reason = error.map { Unmanaged<NSError>.fromOpaque($0).takeRetainedValue().description }
      printed("enclave-failed", [reason ?? "not available"])
    }
    guard let created = createMLDSAKey(&publicKey, &error) else { return failed() }
    let block = take(created)
    let signature = block.withUnsafeBytes { block in
      message.withUnsafeBytes { message in
        signMLDSA(block.baseAddress!, block.count, message.baseAddress!, message.count, &error)
      }
    }
    guard let signature else { return failed() }
    printed(
      "enclave",
      [take(publicKey!).base64EncodedString(), take(signature).base64EncodedString()])
  }
}
