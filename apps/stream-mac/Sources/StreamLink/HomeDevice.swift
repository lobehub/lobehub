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
  /// Whether it can be shown now: online through a LobeHub desktop that publishes its screen.
  public var canStream: Bool
  /// A Windows PC's remote control state when it is not on (`off`, `otherUser`…), for the reason shown.
  public var remoteControl: String?
  /// This device holds a credential from it: it opens with nobody there. Nil from a helper before pairing.
  public var paired: Bool?

  public init(id: String, name: String, platform: String?, online: Bool, lastSeen: Date?, canStream: Bool = false,
              remoteControl: String? = nil, paired: Bool? = nil) {
    self.id = id; self.name = name; self.platform = platform; self.online = online; self.lastSeen = lastSeen
    self.canStream = canStream; self.remoteControl = remoteControl; self.paired = paired
  }
}
