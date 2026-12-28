import CoreGraphics
import Foundation
import MacMediaFacade
import StreamProtocol

/// Tells the viewer the picture's codec and size with its first frame, and again when the size
/// changes: the viewer reconfigures its decoder on it.
final class SelectedOnce: @unchecked Sendable {
  private let lock = NSLock()
  private var size: (Int, Int)?
  private let session: PublisherSession
  private let codec: VideoCodec
  private let source: StreamSource

  init(session: PublisherSession, codec: VideoCodec, source: StreamSource) {
    self.session = session; self.codec = codec; self.source = source
  }

  func announce(width: Int, height: Int) {
    let changed = lock.withLock { () -> Bool in
      guard size?.0 != width || size?.1 != height else { return false }
      size = (width, height)
      return true
    }
    if changed {
      session.sendControl(.selected(.init(codec: codec == .h264 ? .h264 : .hevc, height: height, source: source, width: width)))
    }
  }
}

extension UInt64 {
  var ms: Double { Double(self) / 1_000_000 }
}

/// Whether captured sound goes out; read on the audio queue, set on the control queue.
final class AudioGate: @unchecked Sendable {
  private let lock = NSLock()
  private var value = false
  var enabled: Bool {
    get { lock.withLock { value } }
    set { lock.withLock { value = newValue } }
  }
}

/// The control queue's state as the clipboard and files queues may read it.
final class Access: @unchecked Sendable {
  private let lock = NSLock()
  private var allowed = false
  private var source: StreamSource?
  private var control = false
  private var currentLink: StreamLink?
  private var device: ClipboardBackend?

  private var windows: Set<UInt32> = []
  /// The windows streamed on their own: files may be dropped into them.
  var streamedWindows: Set<UInt32> {
    get { lock.withLock { windows } }
    set { lock.withLock { windows = newValue } }
  }

  /// A Simulator's or phone's own clipboard while it is streamed.
  var deviceClipboard: ClipboardBackend? {
    get { lock.withLock { device } }
    set { lock.withLock { device = newValue } }
  }

  func update(desktopAllowed: Bool, active: (StreamSource, Bool)?, link: StreamLink?) {
    lock.withLock {
      allowed = desktopAllowed
      source = active?.0
      control = active?.1 ?? false
      currentLink = link
    }
  }

  var desktopAllowed: Bool { lock.withLock { allowed } }
  var canControl: Bool { lock.withLock { control } }
  var link: StreamLink? { lock.withLock { currentLink } }
  var streamingDesktop: Bool {
    lock.withLock { source.map { $0.kind == .display || $0.kind == .window } ?? false }
  }

  /// The clipboard the viewer's clipboard messages reach: this Mac's while its desktop or a window
  /// of it is streamed (a remote app opened from the Dock streams windows with no source selected),
  /// a Simulator's or phone's own while that is the source.
  func clipboard(mac: ClipboardBackend) -> ClipboardBackend? {
    if streamingDesktop { return mac }
    if let deviceClipboard { return deviceClipboard }
    return streamedWindows.isEmpty ? nil : mac
  }

  /// Whether this Mac's clipboard is kept in sync with the viewer's.
  var syncsMacClipboard: Bool {
    desktopAllowed && (streamingDesktop || (deviceClipboard == nil && !streamedWindows.isEmpty))
  }

  /// Where what is streamed is now, in global points.
  func frame() -> CGRect? {
    switch lock.withLock({ source }) {
    case .display: return ScreenCapture.mainDisplayFrame
    case let .window(windowId):
      var frame = CGRect.zero
      return LHWindows.frameOfWindow(UInt32(windowId), frame: &frame, title: nil) ? frame : nil
    default: return nil
    }
  }
}

/// Shows a saved file in Finder for the person at this Mac.
func NSWorkspaceReveal(_ file: URL) {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
  process.arguments = ["-R", file.path]
  try? process.run()
}
