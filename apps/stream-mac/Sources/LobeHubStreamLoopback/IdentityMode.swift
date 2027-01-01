import CryptoKit
import Foundation
import StreamProtocol

// --identity: this Mac's side of the stream device identity (StreamIdentity.swift), for the interop
// test that checks it against the app's on real SDPs (identityInterop.integration.test.ts). One JSON
// request per stdin line, one answer per stdout line:
//   {"op":"fingerprint","sdp"}                                             → {"fingerprint"} (null: none)
//   {"op":"sign","seed":hex,"sdp","ownDeviceId","peerDeviceId","role","sessionId"} → {"identity"}
//   {"op":"verify","identity","sdp","ownDeviceId","peerDeviceId","role","sessionId"} → {"valid"}
//     (ownDeviceId is the signer's, as in its own message)
//   {"op":"pairing","publisherKey","sessionId","viewerKey"}                → {"code"}
func runIdentity() -> Never {
  func fields(_ request: [String: Any]) -> StreamIdentityFields? {
    guard let sdp = request["sdp"] as? String, let fingerprint = StreamIdentityFields.sdpFingerprint(sdp),
          let own = request["ownDeviceId"] as? String, let peer = request["peerDeviceId"] as? String,
          let role = (request["role"] as? String).flatMap(StreamIdentityRole.init(rawValue:)),
          let session = request["sessionId"] as? String else { return nil }
    return StreamIdentityFields(fingerprint: fingerprint, ownDeviceId: own, peerDeviceId: peer, role: role, sessionId: session)
  }
  func seed(_ hex: String) -> Data? {
    var bytes = [UInt8]()
    var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2, limitedBy: hex.endIndex) ?? hex.endIndex
      guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
      bytes.append(byte)
      index = next
    }
    return bytes.count == 32 ? Data(bytes) : nil
  }
  while let line = readLine() {
    guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
    switch request["op"] as? String {
    case "fingerprint":
      emit(["fingerprint": (request["sdp"] as? String).flatMap(StreamIdentityFields.sdpFingerprint) ?? NSNull()])
    case "sign":
      guard let fields = fields(request), let message = fields.message, let raw = (request["seed"] as? String).flatMap(seed),
            let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw),
            let signature = try? key.signature(for: message) else {
        emit(["identity": NSNull()])
        continue
      }
      emit(["identity": ["publicKey": StreamIdentityFields.base64urlString(key.publicKey.rawRepresentation),
                         "sig": StreamIdentityFields.base64urlString(signature), "v": StreamIdentityFields.version]])
    case "verify":
      guard let fields = fields(request), let object = request["identity"] as? [String: Any],
            let publicKey = object["publicKey"] as? String, let sig = object["sig"] as? String, let v = object["v"] as? Int else {
        emit(["valid": false])
        continue
      }
      emit(["valid": fields.verify(StreamIdentity(publicKey: publicKey, sig: sig, v: v))])
    case "pairing":
      let code = StreamIdentityFields.pairingCode(publisherKey: request["publisherKey"] as? String ?? "",
                                                  sessionId: request["sessionId"] as? String ?? "",
                                                  viewerKey: request["viewerKey"] as? String ?? "")
      emit(["code": code ?? NSNull()])
    default:
      emit(["error": "unknown op"])
    }
  }
  exit(0)
}
