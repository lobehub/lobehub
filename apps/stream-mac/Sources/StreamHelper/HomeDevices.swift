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

  /// The personal computers running LobeHub's desktop app in a listDevices answer (tRPC's
  /// `result.data.json`), without this one: online first, then the most recently seen. A computer
  /// can be opened as LobeHub's own Remote view decides (canHostStream): online through a desktop
  /// connection that reported it streams. Nil when the answer is not a list (an error, a sign-in that
  /// expired), so a list already shown stays.
  public static func parse(_ data: Data, selfId: String) -> [HomeDevice]? {
    guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let result = root["result"] as? [String: Any], let wrapped = result["data"] as? [String: Any],
          let rows = wrapped["json"] as? [[String: Any]] else { return nil }
    let devices = rows.compactMap { row -> HomeDevice? in
      guard let id = row["deviceId"] as? String, !id.isEmpty, id != selfId,
            (row["scope"] as? String ?? "personal") == "personal" else { return nil }
      let metadata = row["metadata"] as? [String: Any] ?? [:]
      let streams = metadata["streaming"] as? String == "1"
      let remoteControl = metadata["remoteControl"] as? String
      // A CLI connection, a cloud device or a LobeHub too old to stream is no computer to show here.
      guard streams || remoteControl != nil else { return nil }
      let name = [row["friendlyName"], row["hostname"]].lazy.compactMap { $0 as? String }.first { !$0.isEmpty } ?? id
      let lastSeen = (row["lastSeen"] as? String).flatMap { ISO8601DateFormatter.home.date(from: $0) }
      let online = row["online"] as? Bool ?? false
      let desktop = (row["channels"] as? [[String: Any]] ?? []).contains { channel in
        guard let kind = channel["channel"] as? String else { return false }
        return kind == "desktop" || kind.hasPrefix("desktop-")
      }
      return HomeDevice(id: id, name: name, platform: row["platform"] as? String, online: online, lastSeen: lastSeen,
                        canStream: online && streams && desktop, remoteControl: streams ? nil : remoteControl)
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
