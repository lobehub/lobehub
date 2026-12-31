import Foundation

/// One of the person's other computers, as LobeHub Remote's home page lists it: the helper reads the
/// list from the server (device.listDevices) and hands it over the viewer link.
public struct HomeDevice: Codable, Equatable, Sendable {
  public var id: String
  public var name: String
  /// `darwin`, `win32`, `linux`, or nil when the server does not know.
  public var platform: String?
  public var online: Bool
  public var lastSeen: Date?

  public init(id: String, name: String, platform: String?, online: Bool, lastSeen: Date?) {
    self.id = id; self.name = name; self.platform = platform; self.online = online; self.lastSeen = lastSeen
  }
}
