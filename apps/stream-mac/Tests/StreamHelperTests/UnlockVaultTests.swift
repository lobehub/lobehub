import Foundation
import Testing
@testable import StreamHelper

private let config = HelperGatewayConfig(deviceId: "this-mac", gatewayUrl: "wss://gw", serverUrl: "https://app.lobehub.com/",
                                         token: "oidc-token", userId: "u1")

private func answer(_ json: Any) -> Data { try! JSONSerialization.data(withJSONObject: ["result": ["data": ["json": json]]]) }

/// A fake server: each procedure's answer, and the requests it saw.
private final class FakeCreds: @unchecked Sendable {
  let lock = NSLock()
  var answers: [String: Data] = [:]
  var seen: [URLRequest] = []
  var fetch: UnlockVault.Fetch {
    { [self] request, done in
      let procedure = request.url!.path.components(separatedBy: "market.creds.").last!
      let data = lock.withLock { seen.append(request); return answers[procedure] }
      done(data)
    }
  }
  func body(_ index: Int) -> [String: Any] {
    let request = lock.withLock { seen[index] }
    let root = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
    return root["json"] as! [String: Any]
  }
}

@Test func theKeyIsTheOneTheWebViewerSavesUnder() {
  // deviceUnlockCredKey("Mac_Mini.local--2") in packages/const.
  #expect(UnlockVault.key(deviceId: "Mac_Mini.local--2") == "lobehub-device-unlock-mac-mini-local-2")
}

@Test func readsTheSavedPasswordOfThatMac() async {
  let creds = FakeCreds()
  creds.answers["list"] = answer(["data": [["id": 7, "key": "lobehub-device-unlock-other"], ["id": 9, "key": "lobehub-device-unlock-mac-1"]]])
  creds.answers["get"] = answer(["plaintext": ["MAC_LOGIN_PASSWORD": "hunter2"]])
  let vault = UnlockVault(fetch: creds.fetch)
  vault.setConfig(config)
  let password = await withCheckedContinuation { done in vault.read(deviceId: "mac-1") { done.resume(returning: $0) } }
  #expect(password == "hunter2")
  let get = creds.seen[1]
  #expect(get.httpMethod == "GET")
  #expect(get.value(forHTTPHeaderField: "Oidc-Auth") == "oidc-token")
  #expect(get.value(forHTTPHeaderField: "X-Workspace-Id") == nil)
  let input = URLComponents(url: get.url!, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "input" }!.value!
  let json = try! JSONSerialization.jsonObject(with: Data(input.utf8)) as! [String: [String: Any]]
  #expect(json["json"]?["id"] as? Int == 9)
  #expect(json["json"]?["decrypt"] as? Bool == true)
}

@Test func nothingSavedOrSignedOutReadsNil() async {
  let creds = FakeCreds()
  creds.answers["list"] = answer(["data": [["id": 7, "key": "lobehub-device-unlock-other"]]])
  let vault = UnlockVault(fetch: creds.fetch)
  let signedOut = await withCheckedContinuation { done in vault.read(deviceId: "mac-1") { done.resume(returning: $0) } }
  #expect(signedOut == nil)
  #expect(creds.seen.isEmpty)
  vault.setConfig(config)
  let none = await withCheckedContinuation { done in vault.read(deviceId: "mac-1") { done.resume(returning: $0) } }
  #expect(none == nil)
  #expect(creds.seen.count == 1)
}

@Test func savingReplacesTheEntryOrCreatesIt() async {
  let creds = FakeCreds()
  creds.answers["list"] = answer(["data": [["id": 9, "key": "lobehub-device-unlock-mac-1"]]])
  creds.answers["update"] = answer(["ok": true])
  creds.answers["createKV"] = answer(["id": 10])
  let vault = UnlockVault(fetch: creds.fetch)
  vault.setConfig(config)
  let updated = await withCheckedContinuation { done in
    vault.save(deviceId: "mac-1", name: "Mac login password · mac-1", password: "new") { done.resume(returning: $0) }
  }
  #expect(updated)
  #expect(creds.seen[1].url!.path.hasSuffix("market.creds.update"))
  #expect(creds.body(1)["id"] as? Int == 9)
  #expect(creds.body(1)["values"] as? [String: String] == ["MAC_LOGIN_PASSWORD": "new"])

  let created = await withCheckedContinuation { done in
    vault.save(deviceId: "mac-2", name: "Mac login password · mac-2", password: "pw") { done.resume(returning: $0) }
  }
  #expect(created)
  #expect(creds.seen[3].url!.path.hasSuffix("market.creds.createKV"))
  #expect(creds.body(3)["key"] as? String == "lobehub-device-unlock-mac-2")
  #expect(creds.body(3)["type"] as? String == "kv-env")
}
