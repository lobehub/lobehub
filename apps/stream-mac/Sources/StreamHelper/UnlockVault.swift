import Foundation

/// A Mac's login password in the person's Vault (LobeHub Cloud's credentials, `market.creds`), read and
/// saved with the helper's sign-in for the viewer unlocking that Mac, as the web viewer does
/// (src/services/deviceUnlockVault.ts). Always the personal Vault: no workspace is named. The password
/// passes through memory only; it is never logged or written here.
public final class UnlockVault: @unchecked Sendable {
  public typealias Fetch = HomeFeed.Fetch

  /// packages/const/src/deviceUnlock.ts: the entry's key and its one value.
  static let keyPrefix = "lobehub-device-unlock-"
  static let valueName = "MAC_LOGIN_PASSWORD"

  public let queue = DispatchQueue(label: "lobehub.stream.helper.vault")
  private let fetch: Fetch
  private var config: HelperGatewayConfig?

  public init(fetch: @escaping Fetch = HomeFeed.urlSession) { self.fetch = fetch }

  public func setConfig(_ next: HelperGatewayConfig?) { queue.async { self.config = next } }

  /// The saved password of `deviceId`; nil when none is saved, signed out, or the Vault could not be read.
  public func read(deviceId: String, done: @escaping @Sendable (String?) -> Void) {
    queue.async {
      guard let config = self.config else { return done(nil) }
      self.entryId(deviceId: deviceId, config: config) { id in
        guard let id, let request = Self.request(config, "get", query: ["decrypt": true, "id": id]) else { return done(nil) }
        self.fetch(request) { data in done(data.flatMap(Self.password)) }
      }
    }
  }

  /// Saves `password` for `deviceId` under `name`, replacing the one saved; `done(true)` once stored.
  public func save(deviceId: String, name: String, password: String, done: @escaping @Sendable (Bool) -> Void) {
    queue.async {
      guard let config = self.config else { return done(false) }
      let values = [Self.valueName: password]
      self.entryId(deviceId: deviceId, config: config) { id in
        let request = id.map { Self.request(config, "update", body: ["id": $0, "values": values]) }
          ?? Self.request(config, "createKV", body: ["key": Self.key(deviceId: deviceId), "name": name, "type": "kv-env", "values": values])
        guard let request else { return done(false) }
        self.fetch(request) { data in done(data != nil) }
      }
    }
  }

  private func entryId(deviceId: String, config: HelperGatewayConfig, done: @escaping @Sendable (Int?) -> Void) {
    guard let request = Self.request(config, "list") else { return done(nil) }
    let key = Self.key(deviceId: deviceId)
    fetch(request) { data in done(data.flatMap { Self.entryId($0, key: key) }) }
  }

  // MARK: - Wire

  /// deviceUnlockCredKey: lowercased, each run of other characters than a–z and 0–9 one hyphen.
  static func key(deviceId: String) -> String {
    var key = keyPrefix
    var hyphen = false
    for scalar in deviceId.lowercased().unicodeScalars {
      if ("a"..."z").contains(scalar) || ("0"..."9").contains(scalar) {
        key.unicodeScalars.append(scalar)
        hyphen = false
      } else if !hyphen {
        key.append("-")
        hyphen = true
      }
    }
    return key
  }

  /// A tRPC call of `market.creds.<procedure>` on the sign-in's server: a query in the URL, a mutation
  /// in the body, each wrapped as the superjson transformer reads it (`{"json": …}`).
  static func request(_ config: HelperGatewayConfig, _ procedure: String, query: [String: Any]? = nil,
                      body: [String: Any]? = nil) -> URLRequest? {
    let base = config.serverUrl.hasSuffix("/") ? String(config.serverUrl.dropLast()) : config.serverUrl
    guard var components = URLComponents(string: base + "/trpc/lambda/market.creds." + procedure),
          components.scheme?.hasPrefix("http") == true else { return nil }
    if let query {
      guard let input = try? JSONSerialization.data(withJSONObject: ["json": query]) else { return nil }
      components.queryItems = [URLQueryItem(name: "input", value: String(decoding: input, as: UTF8.self))]
    }
    guard let url = components.url else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = body == nil ? "GET" : "POST"
    if let body { request.httpBody = try? JSONSerialization.data(withJSONObject: ["json": body]) }
    request.setValue(config.token, forHTTPHeaderField: "Oidc-Auth")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.timeoutInterval = 15
    return request
  }

  /// The id of the entry named `key` in a `list` answer (`{ data: [{ id, key }] }`).
  static func entryId(_ data: Data, key: String) -> Int? {
    guard let rows = (json(data)?["data"] as? [[String: Any]]) else { return nil }
    return rows.first { $0["key"] as? String == key }?["id"] as? Int
  }

  /// The password in a decrypted `get` answer (`{ plaintext: { MAC_LOGIN_PASSWORD } }`); nil when empty.
  static func password(_ data: Data) -> String? {
    guard let value = (json(data)?["plaintext"] as? [String: Any])?[valueName] as? String, !value.isEmpty else { return nil }
    return value
  }

  private static func json(_ data: Data) -> [String: Any]? {
    let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    return ((root?["result"] as? [String: Any])?["data"] as? [String: Any])?["json"] as? [String: Any]
  }
}
