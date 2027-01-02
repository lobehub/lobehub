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
  /// Files dragged out of the picture (pullDragOut): what they are, then whether all came.
  public var onDragOutItems: ((_ id: Int, [DragOutMessage.Item]) -> Void)?
  public var onDragOutDone: ((_ id: Int, _ copied: Bool, _ error: String?) -> Void)?

  private let link: ViewerLinkClient
  private let queue: DispatchQueue
  private let clipboard: ClipboardClient
  private let clipboardSync: ViewerClipboardSync
  private let hold: PasteHold
  private let files: FileSender
  private let dragOut: DragOutReceiver
  private var player: OpusPlayer?
  /// Sound packets played since the last call and dropped in all; nil while no sound plays.
  public func takeAudioCounts() -> (played: Int, dropped: Int)? { player?.takeCounts() }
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
    dragOut = DragOutReceiver { [link] data in link.sendFiles(data, binary: false) }
    sync.onFailed = { [weak self] reason, message in DispatchQueue.main.async { self?.onClipboardFailed?(reason, message) } }
    hold.onPasteTimeout = { [weak self] in DispatchQueue.main.async { self?.onPasteDropped?() } }
    hold.onPasteBusy = { [weak self] in DispatchQueue.main.async { self?.onPasteDropped?() } }
    files.onUpdate = { [weak self] update in DispatchQueue.main.async { self?.onFileUpdate?(update) } }
    link.onClipboard = { [clipboard] data, binary in clipboard.onMessage(data, binary: binary) }
    dragOut.onItems = { [weak self] id, items in DispatchQueue.main.async { self?.onDragOutItems?(id, items) } }
    dragOut.onDone = { [weak self] id, copied, error in DispatchQueue.main.async { self?.onDragOutDone?(id, copied, error) } }
    link.onFiles = { [files, dragOut] data, binary in
      if !dragOut.onMessage(data, binary: binary) { files.onMessage(data, binary: binary) }
    }
    link.onAudio = { [weak self] _, packet in self?.play(packet) }
  }

  /// Input from the window, in order, held behind a clipboard on its way when it is a shortcut.
  public func input(_ message: InputMessage) { queue.async { self.hold.push(message) } }

  /// The publisher's platform: a PC's paste is Ctrl+V, which the paste hold waits behind instead.
  public func setRemotePlatform(_ platform: String?) { queue.async { self.hold.setRemotePlatform(platform) } }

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

  /// The pointer left the window holding the button: the files of the drag on the other Mac, if it
  /// is dragging any, come into `folder`.
  public func pullDragOut(id: Int, into folder: URL) { queue.async { self.dragOut.start(id: id, into: folder) } }

  public func cancelDragOut(id: Int) { queue.async { self.dragOut.cancel(id: id) } }

  /// The clipboard menu's Send: this Mac's clipboard onto the other's. `done` (main thread) gets
  /// what to tell the person.
  public func sendClipboard(done: @escaping (String) -> Void) {
    queue.async {
      let content: ClipboardContent?
      do { content = try MacPasteboard().read() } catch {
        DispatchQueue.main.async { done(T("streaming.clipboard.readFailed", ["detail": "\(error)"])) }
        return
      }
      guard let content else { DispatchQueue.main.async { done(T("streaming.clipboard.localEmpty")) }; return }
      self.clipboard.put(content) { error in
        DispatchQueue.main.async {
          done(error.map { T("streaming.clipboard.failed", ["detail": "\($0)"]) } ?? T("streaming.clipboard.sent"))
        }
      }
    }
  }

  /// The clipboard menu's Fetch: the other Mac's clipboard onto this one.
  public func fetchClipboard(done: @escaping (String) -> Void) {
    queue.async {
      self.clipboard.get { result in
        let text: String
        switch result {
        case let .failure(error): text = T("streaming.clipboard.failed", ["detail": "\(error)"])
        case .success(nil): text = T("streaming.clipboard.empty")
        case let .success(content?):
          do {
            try MacPasteboard().write(content)
            text = T(content.mime == .png ? "streaming.clipboard.fetchedImage" : "streaming.clipboard.fetchedText")
          } catch {
            text = T("streaming.clipboard.writeFailed", ["detail": "\(error)"])
          }
        }
        DispatchQueue.main.async { done(text) }
      }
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
      self.dragOut.stop()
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
