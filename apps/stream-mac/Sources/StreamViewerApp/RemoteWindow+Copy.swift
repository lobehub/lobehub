import Foundation
import StreamProtocol

/// What the viewer window says and sends, apart from its behaviour.
extension RemoteWindow {
  static func describe(_ reason: String?) -> String {
    switch reason {
    case "busy": String(localized: "Someone else is viewing that computer.")
    case "target_offline": String(localized: "That computer is offline.")
    case "connect_timeout", "connection_failed": String(localized: "Could not connect to that computer.")
    case "connection_lost": String(localized: "The connection was lost.")
    case "peer_closed": String(localized: "The other computer ended the session.")
    case "peer_local_network_denied": String(localized: "macOS keeps LobeHub off the local network on the other Mac.")
    case "local_network_denied": String(localized: "macOS keeps LobeHub off the local network on this Mac. Allow it in System Settings › Privacy & Security › Local Network.")
    default: String(localized: "The session ended.")
    }
  }

  static func describeFile(_ reason: String, _ message: String?) -> String {
    switch reason {
    case "folder": String(localized: "Folders cannot be sent yet.")
    case "not_allowed": String(localized: "The other computer does not take files right now.")
    case "downloads_denied": String(localized: "LobeHub may not write to Downloads on the other computer.")
    case "too_large_for_relay": String(localized: "That file is too large to send over a relayed connection.")
    case "cancelled", "ended": String(localized: "The file was not sent.")
    default: message.map { String(localized: "The file could not be sent: \($0)") } ?? String(localized: "The file could not be sent.")
    }
  }

  static func json(_ source: StreamSource) -> [String: Any] {
    switch source {
    case .display: ["kind": "display"]
    case let .window(windowId): ["kind": "window", "windowId": windowId]
    case let .simulator(udid): ["kind": "simulator", "udid": udid]
    case let .android(serial): ["kind": "android", "serial": serial]
    }
  }

  static func json(_ quality: StreamQuality) -> [String: Any] {
    var out: [String: Any] = [:]
    if let v = quality.maxBitrate { out["maxBitrate"] = v }
    if let v = quality.maxShortSide { out["maxShortSide"] = v }
    if let v = quality.scale { out["scale"] = v }
    return out
  }


  /// The title bar's text: the window streamed, else the Mac.
  static func title(of source: StreamSource, name: String) -> String {
    if case .window = source { return "" }
    return name
  }
}
