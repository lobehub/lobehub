import Foundation
import StreamLink
import StreamProtocol
import StreamPublisher

/// Everything of one remote Mac that is not the picture: input through the paste hold, clipboard
/// sync while the window is in front, files dropped on the picture, and the remote sound. Runs on
/// the link's queue; callbacks arrive on the main thread.
public final class RemoteSession {
  public var onFileUpdate: ((FileTransferUpdate) -> Void)?
  public var onClipboardFailed: ((ClipboardSyncFailure, String?) -> Void)?
  public var onPasteDropped: (() -> Void)?

  private let link: ViewerLinkClient
  private let queue: DispatchQueue
  private let clipboard: ClipboardClient
  private let clipboardSync: ViewerClipboardSync
  private let hold: PasteHold
  private let files: FileSender
  private var player: OpusPlayer?
  private var soundOn = true
  private var nextFile = 1
  private var nextBatch = 1

  public init(link: ViewerLinkClient) {
    self.link = link
    queue = link.queue
    let clipboard = ClipboardClient(queue: link.queue) { [link] wire in link.sendClipboard(wire.data, binary: wire.binary) }
    let sync = ViewerClipboardSync(client: clipboard)
    self.clipboard = clipboard
    clipboardSync = sync
    hold = PasteHold(queue: link.queue, delivery: { sync.delivery }, preparePaste: { sync.preparePaste() }) { [link] in link.send($0) }
    files = FileSender(queue: link.queue, available: { true }) { [link] data, binary in link.sendFiles(data, binary: binary) }
    sync.onFailed = { [weak self] reason, message in DispatchQueue.main.async { self?.onClipboardFailed?(reason, message) } }
    hold.onPasteTimeout = { [weak self] in DispatchQueue.main.async { self?.onPasteDropped?() } }
    hold.onPasteBusy = { [weak self] in DispatchQueue.main.async { self?.onPasteDropped?() } }
    files.onUpdate = { [weak self] update in DispatchQueue.main.async { self?.onFileUpdate?(update) } }
    link.onClipboard = { [clipboard] data, binary in clipboard.onMessage(data, binary: binary) }
    link.onFiles = { [files] data, binary in files.onMessage(data, binary: binary) }
    link.onAudio = { [weak self] _, packet in self?.play(packet) }
  }

  /// Input from the window, in order, held behind a clipboard on its way when it is a shortcut.
  public func input(_ message: InputMessage) { queue.async { self.hold.push(message) } }

  /// The window is in front: what is copied on either Mac is on both.
  public func setInStream(_ inStream: Bool) { queue.async { self.clipboardSync.setActive(inStream) } }

  /// Sends files dropped on the picture and drops them at that point (0..1) on the other Mac.
  /// `windowId`: dropped on that streamed window's own window here (a fusion window).
  public func drop(_ urls: [URL], x: Double, y: Double, windowId: Int? = nil) {
    queue.async {
      let batch = self.nextBatch
      self.nextBatch += 1
      for url in urls {
        self.files.add(id: self.nextFile, url: url, batch: batch)
        self.nextFile += 1
      }
      self.files.place(batch: batch, x: min(max(x, 0), 1), y: min(max(y, 0), 1), windowId: windowId)
    }
  }

  public func setSound(_ on: Bool) {
    queue.async {
      self.soundOn = on
      if !on { self.player?.stop() }
    }
  }

  public func close() {
    queue.async {
      self.hold.close()
      self.files.close()
      self.clipboardSync.setActive(false)
      self.clipboard.close()
      self.player?.stop()
      self.player = nil
    }
  }

  private func play(_ packet: Data) {
    guard soundOn else { return }
    if player == nil { player = OpusPlayer() }
    player?.play(packet)
  }
}
