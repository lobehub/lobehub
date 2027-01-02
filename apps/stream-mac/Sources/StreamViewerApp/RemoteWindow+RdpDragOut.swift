import AppKit
import StreamProtocol
import UniformTypeIdentifiers

/// Files dragged out of the picture onto this Mac. When the pointer leaves the window with the button
/// held, the other side looks for a file drag under way there:
/// - a Windows PC over Remote Desktop catches it at the edge it left (DragCatch.cc), cancels it and
///   copies the files into this PC's LobeHub drive (.drag-out/<id>);
/// - a Mac reads its drag pasteboard, cancels the drag and sends the files on the files channel
///   (DragOutSender), written to the same place.
/// The drag is taken over here as file promises, each kept by moving its file from there to where it
/// was dropped.
extension RemoteWindow {
  func wireRdpDragOut() {
    view.onDragOutBack = { [weak self] in self?.dragOutCameBack() }
    session.onDragOutItems = { [weak self] id, items in
      self?.dragItemsArrived(id, items.map { (name: $0.name, folder: $0.folder) }, host: .mac)
    }
    session.onDragOutDone = { [weak self] id, copied, error in self?.dragCopied(id, copied, error, key: "streaming.files.dragOutFailed") }
  }

  /// Remote Desktop catches drags at the PC's edge; off, a Mac that sends dragged files does.
  func takeRdpDragsOut(_ on: Bool) {
    view.endDragOut()
    rdpDragOut = nil
    if on {
      view.onDragOut = { [weak self] in self?.rdpPointerLeft() }
    } else {
      updateHostDragOut()
    }
  }

  /// The Mac's sources said whether it sends dragged files.
  func updateHostDragOut() {
    guard rdp == nil else { return }
    view.onDragOut = hostDragsOut ? { [weak self] in self?.macPointerLeft() } : nil
  }

  private func dragOutFolder(_ id: Int) -> URL {
    RdpTransfer.folder(deviceId: deviceId).appendingPathComponent(".drag-out", isDirectory: true)
      .appendingPathComponent("\(id)", isDirectory: true)
  }

  private func rdpPointerLeft() {
    guard let client = rdp, let p = view.lastOnPicture,
          let at = RdpClient.pixel(p.x, p.y, in: client.size) else { return }
    rdpDragOutNext += 1
    let id = rdpDragOutNext
    rdpDragOut = RdpDragOutState(id: id, folder: dragOutFolder(id))
    send(["type": "rdp-drag-out", "id": id, "x": Int(at.x), "y": Int(at.y)])
  }

  private func macPointerLeft() {
    guard state == "connected" else { return }
    rdpDragOutNext += 1
    let id = rdpDragOutNext
    let folder = dragOutFolder(id)
    rdpDragOut = RdpDragOutState(id: id, folder: folder)
    session.pullDragOut(id: id, into: folder)
  }

  private func dragOutCameBack() {
    // Back on the picture before the files were known: the other side's drag goes on there.
    if rdp == nil, let state = rdpDragOut { session.cancelDragOut(id: state.id) }
    rdpDragOut = nil
  }

  /// Answers about a drag out of Remote Desktop, which come while RDP is up; false for any other control.
  func takeDragOutAnswer(_ message: ControlMessage) -> Bool {
    switch message {
    case let .rdpDragFiles(answer): dragItemsArrived(answer.id, answer.files.map { (name: $0.name, folder: $0.folder) }, host: .pc)
    case let .rdpDragCopied(answer): dragCopied(answer.id, answer.copied, answer.error, key: "streaming.rdp.dragOutFailed")
    default: return false
    }
    return true
  }

  enum DragOutHost { case pc, mac }

  private func dragItemsArrived(_ id: Int, _ items: [(name: String, folder: Bool)], host: DragOutHost) {
    guard let state = rdpDragOut, state.id == id else { return }
    // Nothing to take over (no file drag there), or the button is already up.
    guard !items.isEmpty, view.draggingOut, NSEvent.pressedMouseButtons & 1 != 0, let event = view.dragOutEvent else {
      if host == .mac, !items.isEmpty { session.cancelDragOut(id: id) }
      rdpDragOut = nil
      return
    }
    startDragOut(items, state: state, event: event, host: host)
  }

  private func dragCopied(_ id: Int, _ copied: Bool, _ error: String?, key: String) {
    guard let state = rdpDragOutsInFlight[id] ?? (rdpDragOut?.id == id ? rdpDragOut : nil) else { return }
    state.copied(copied, error: error)
    if !copied { showToast(T(key, ["reason": error ?? ""]), hideAfter: 8) }
  }

  private func startDragOut(_ items: [(name: String, folder: Bool)], state: RdpDragOutState, event: NSEvent, host: DragOutHost) {
    let at = view.convert(event.locationInWindow, from: nil)
    let dragging = items.enumerated().map { index, file -> NSDraggingItem in
      let type: UTType = file.folder ? .folder : (UTType(filenameExtension: (file.name as NSString).pathExtension) ?? .data)
      let provider = NSFilePromiseProvider(fileType: type.identifier, delegate: state)
      provider.userInfo = file.name
      let item = NSDraggingItem(pasteboardWriter: provider)
      item.setDraggingFrame(NSRect(x: at.x - 24 + CGFloat(index * 6), y: at.y - 24 - CGFloat(index * 6), width: 48, height: 48),
                            contents: NSWorkspace.shared.icon(for: type))
      return item
    }
    rdpDragOutsInFlight[state.id] = state
    view.beginDraggingSession(with: dragging, event: event, source: state)
    state.onEnd = { [weak self, weak state] dropped in
      guard let self else { return }
      self.view.endDragOut()
      guard let state else { return }
      // Dropped nowhere: a Mac stops sending what nobody takes.
      if !dropped, host == .mac { self.session.cancelDragOut(id: state.id) }
      DispatchQueue.main.asyncAfter(deadline: .now() + (dropped ? 600 : 5)) { [weak self] in
        self?.rdpDragOutsInFlight[state.id] = nil
        state.discard()
      }
    }
    rdpDragOut = nil
  }
}

/// One drag out: its promises wait for the copy, then move the copies where they were dropped.
final class RdpDragOutState: NSObject, NSFilePromiseProviderDelegate, NSDraggingSource, @unchecked Sendable {
  let id: Int
  let folder: URL
  /// The drag here ended; true when something took the files.
  var onEnd: ((_ dropped: Bool) -> Void)?
  private let condition = NSCondition()
  private var result: Result<Void, Error>?
  private let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.qualityOfService = .userInitiated
    return queue
  }()

  init(id: Int, folder: URL) {
    self.id = id
    self.folder = folder
  }

  func copied(_ ok: Bool, error: String?) {
    condition.lock()
    result = ok ? .success(()) : .failure(NSError(domain: "LobeHubRemote", code: 1,
                                                    userInfo: [NSLocalizedDescriptionKey: error ?? "The files did not come."]))
    condition.broadcast()
    condition.unlock()
  }

  /// What was copied and nobody took: gone after a while.
  func discard() { try? FileManager.default.removeItem(at: folder) }

  // MARK: NSFilePromiseProviderDelegate

  func operationQueue(for filePromiseProvider: NSFilePromiseProvider) -> OperationQueue { queue }

  func filePromiseProvider(_ filePromiseProvider: NSFilePromiseProvider, fileNameForType fileType: String) -> String {
    filePromiseProvider.userInfo as? String ?? "File"
  }

  func filePromiseProvider(_ filePromiseProvider: NSFilePromiseProvider, writePromiseTo url: URL,
                           completionHandler: @escaping (Error?) -> Void) {
    guard let name = filePromiseProvider.userInfo as? String else { return completionHandler(CocoaError(.fileNoSuchFile)) }
    // Waits on the promise queue (never the main thread) for the copy: a big folder takes a while.
    condition.lock()
    let deadline = Date().addingTimeInterval(30 * 60)
    while result == nil, condition.wait(until: deadline) {}
    let outcome = result
    condition.unlock()
    switch outcome {
    case .success?:
      do {
        try FileManager.default.moveItem(at: folder.appendingPathComponent(name), to: url)
        completionHandler(nil)
      } catch {
        completionHandler(error)
      }
    case let .failure(error)?: completionHandler(error)
    case nil: completionHandler(CocoaError(.fileReadUnknown))
    }
  }

  // MARK: NSDraggingSource

  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
    context == .outsideApplication ? .copy : []
  }

  func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
    let dropped = !operation.isEmpty
    DispatchQueue.main.async { self.onEnd?(dropped) }
  }
}
