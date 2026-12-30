import Foundation
import StreamGateway
import StreamLink
import StreamProtocol
import StreamPublisher
import StreamViewer

/// One viewing session of another Mac in the helper, and the links (the desktop viewer and remote
/// apps' proxies) that show it.
final class HelperViewerSession {
  let id: String
  let peer: String
  var relayOnly: Bool
  var viewer: ViewerSession?
  var pending: [StreamSignalDelivery] = []
  var links: [ObjectIdentifier: FrameSocket] = [:]
  var state = "opening"
  var connectTimer: DispatchWorkItem?
  var disconnectTimer: DispatchWorkItem?
  var relays: TurnRelays?
  var localNetworkTimer: DispatchWorkItem?
  // Only the requesting main window may exchange RDP bytes, never an app proxy.
  var rdpOwner: (key: ObjectIdentifier, id: Data)?
  /// Links that show the selected source; a proxy app showing windows only is not one.
  var mainLinks: Set<ObjectIdentifier> = []
  /// Which links opened each window, by window id; the publisher streams it while any does.
  var windowLinks: [UInt32: Set<ObjectIdentifier>] = [:]
  /// Which window each window stream's SSRC carries (window-stream).
  var ssrcWindow: [UInt32: UInt32] = [:]
  var windowsAskers: [(link: ObjectIdentifier, bundleId: String?)] = []

  func takeAsker(for bundleId: String?) -> ObjectIdentifier? {
    // An untagged reply can also come from a publisher predating tagged launches.
    if let index = windowsAskers.firstIndex(where: { $0.bundleId == bundleId }) {
      return windowsAskers.remove(at: index).link
    }
    guard bundleId == nil, !windowsAskers.isEmpty else { return nil }
    return windowsAskers.removeFirst().link
  }
  /// The app each proxy link stands for (open's bundleId), and which audio SSRC is which app's.
  var linkBundles: [ObjectIdentifier: String] = [:]
  var audioBundles: [UInt32: String] = [:]
  /// The files channel every link shares.
  var files = SharedFiles<ObjectIdentifier>()
  init(id: String, peer: String, relayOnly: Bool) { self.id = id; self.peer = peer; self.relayOnly = relayOnly }
}
