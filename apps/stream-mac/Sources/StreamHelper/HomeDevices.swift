import Foundation
import StreamLink

/// The person's other computers, read from the server with the sign-in LobeHub hands the helper
/// (its OIDC token follows every refresh), for LobeHub Remote's home page.
public enum HomeDevices {
  /// GET device.listDevices on the sign-in's server; nil when its URL is not one.
  public static func request(_ config: HelperGatewayConfig) -> URLRequest? {
    let base = config.serverUrl.hasSuffix("/") ? String(config.serverUrl.dropLast()) : config.serverUrl
    guard let url = URL(string: base + "/trpc/lambda/device.listDevices"), url.scheme?.hasPrefix("http") == true else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.setValue(config.token, forHTTPHeaderField: "Oidc-Auth")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.timeoutInterval = 15
    return request
  }

  /// The personal computers in a listDevices answer (tRPC's `result.data.json`), without this one:
  /// online first, then the most recently seen. Nil when the answer is not a list (an error, a sign-in
  /// that expired), so a list already shown stays.
  public static func parse(_ data: Data, selfId: String) -> [HomeDevice]? {
    guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let result = root["result"] as? [String: Any], let wrapped = result["data"] as? [String: Any],
          let rows = wrapped["json"] as? [[String: Any]] else { return nil }
    let devices = rows.compactMap { row -> HomeDevice? in
      guard let id = row["deviceId"] as? String, !id.isEmpty, id != selfId,
            (row["scope"] as? String ?? "personal") == "personal" else { return nil }
      let name = [row["friendlyName"], row["hostname"]].lazy.compactMap { $0 as? String }.first { !$0.isEmpty } ?? id
      let lastSeen = (row["lastSeen"] as? String).flatMap { ISO8601DateFormatter.home.date(from: $0) }
      return HomeDevice(id: id, name: name, platform: row["platform"] as? String, online: row["online"] as? Bool ?? false,
                        lastSeen: lastSeen)
    }
    return devices.sorted {
      if $0.online != $1.online { return $0.online }
      return ($0.lastSeen ?? .distantPast) > ($1.lastSeen ?? .distantPast)
    }
  }
}

extension ISO8601DateFormatter {
  /// The server's timestamps: ISO 8601 with milliseconds.
  nonisolated(unsafe) static let home: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()
}
