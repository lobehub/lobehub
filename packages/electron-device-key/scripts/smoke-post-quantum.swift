import CryptoKit
import Foundation

// Compiled by smoke.mjs together with native/PostQuantum.swift. Without arguments it prints, for an
// ML-KEM key in the Secure Enclave, a name, its public key and its block in base64; with a block and
// a ciphertext, the secret. With a message it prints, for an ML-DSA key in the Secure Enclave and
// one in software: a name, then the public key and the signature of the message, or the reason why
// there are none. No part needs a signed app.

func printed(_ name: String, _ parts: [String]) { print(([name] + parts).joined(separator: " ")) }

func take(_ pointer: UnsafeMutableRawPointer) -> Data {
  Unmanaged<NSData>.fromOpaque(pointer).takeRetainedValue() as Data
}

@main struct Smoke {
  static func main() throws {
    let arguments = CommandLine.arguments.dropFirst().map { Data(base64Encoded: $0)! }
    guard arguments.count == 1, let message = arguments.first else {
      if arguments.isEmpty { createKEM() } else { decapsulate(arguments[0], arguments[1]) }
      return
    }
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
    guard let created = createMLDSAKey(&publicKey, &error) else { return failed(error) }
    let block = take(created)
    let signature = block.withUnsafeBytes { block in
      message.withUnsafeBytes { message in
        signMLDSA(block.baseAddress!, block.count, message.baseAddress!, message.count, &error)
      }
    }
    guard let signature else { return failed(error) }
    printed(
      "enclave",
      [take(publicKey!).base64EncodedString(), take(signature).base64EncodedString()])
  }
  static func failed(_ error: UnsafeMutableRawPointer?) {
    let reason = error.map { Unmanaged<NSError>.fromOpaque($0).takeRetainedValue().description }
    printed("enclave-failed", [reason ?? "not available"])
  }

  static func createKEM() {
    var publicKey: UnsafeMutableRawPointer?
    var error: UnsafeMutableRawPointer?
    guard let created = createMLKEMKey(&publicKey, &error) else { return failed(error) }
    printed(
      "enclave",
      [take(publicKey!).base64EncodedString(), take(created).base64EncodedString()])
  }

  static func decapsulate(_ block: Data, _ ciphertext: Data) {
    var error: UnsafeMutableRawPointer?
    let secret = block.withUnsafeBytes { block in
      ciphertext.withUnsafeBytes { ciphertext in
        decapsulateMLKEM(
          block.baseAddress!, block.count, ciphertext.baseAddress!, ciphertext.count, &error)
      }
    }
    guard let secret else { return failed(error) }
    printed("enclave", [take(secret).base64EncodedString()])
  }
}
