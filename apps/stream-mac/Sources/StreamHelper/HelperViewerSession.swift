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
  /// Trusting the publisher's changed key again: its hello asks for the six digits.
  var retrust = false
  /// The publisher's last consent state was confirm-code: the person there is comparing the digits.
  var codeCompared = false
  /// Signs this end's answers and checks the publisher's offers; set once the session is made.
  var identity: SessionIdentityGate!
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
  /// Remember the latest mask for a link joining an already streaming window.
  private(set) var streams: [UInt32: ControlMessage.WindowStream] = [:]

  func stream(for windowId: UInt32) -> ControlMessage.WindowStream? {
    streams.values.first { $0.windowId == Int(windowId) }
  }

  /// A new SSRC needs a keyframe. A change of size or opacity alone does not.
  func receive(_ stream: ControlMessage.WindowStream) -> Bool {
    guard windowLinks[UInt32(stream.windowId)]?.isEmpty == false else { return false }
    let ssrc = UInt32(stream.ssrc)
    if let old = self.stream(for: UInt32(stream.windowId)), old.ssrc != stream.ssrc {
      streams[UInt32(old.ssrc)] = nil
    }
    return streams.updateValue(stream, forKey: ssrc)?.windowId != stream.windowId
  }

  func forgetWindow(_ windowId: UInt32) {
    windowLinks[windowId] = nil
    if let stream = stream(for: windowId) { streams[UInt32(stream.ssrc)] = nil }
  }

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
