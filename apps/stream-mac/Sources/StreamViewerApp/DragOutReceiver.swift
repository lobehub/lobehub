import Foundation
import StreamProtocol

/// The viewer's side of files dragged out of a Mac's picture (DragOut.swift): writes what the
/// publisher sends under one folder per drag and acknowledges the bytes written. Runs on the link's
/// queue.
final class DragOutReceiver {
  /// The dragged items, once the publisher said what they are (none: no file drag there).
  var onItems: ((_ id: Int, [DragOutMessage.Item]) -> Void)?
  /// Every file is written (or one could not be).
  var onDone: ((_ id: Int, _ copied: Bool, _ error: String?) -> Void)?

  private let send: (Data) -> Void
  private struct Pull {
    let id: Int
    let folder: URL
    var handle: FileHandle?
    var left = 0
    var received = 0
    var acked = 0
  }
  private var pull: Pull?

  init(send: @escaping (Data) -> Void) { self.send = send }

  /// Asks for the files of the drag the pointer took out of the window, into `folder`.
  func start(id: Int, into folder: URL) {
    stop()
    try? FileManager.default.removeItem(at: folder)
    pull = Pull(id: id, folder: folder)
    send(DragOutMessage.pull(id: id).json)
  }

  /// A frame from the publisher of this exchange; false when it is not one.
  func onMessage(_ data: Data, binary: Bool) -> Bool {
    if binary {
      write(data)
      return true
    }
    guard DragOutMessage.isDragOut(data) else { return false }
    guard let message = DragOutMessage.parse(data), let current = pull, message.id == current.id else { return true }
    switch message {
    case let .pulled(id, items):
      if items.isEmpty { pull = nil }
      onItems?(id, items)
    case let .file(id, path, size, folder):
      pull?.handle?.closeFile()
      pull?.handle = nil
      let url = current.folder.appendingPathComponent(path, isDirectory: folder)
      do {
        if folder {
          try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        } else {
          try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
          guard FileManager.default.createFile(atPath: url.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
          pull?.handle = try FileHandle(forWritingTo: url)
          pull?.left = size
        }
      } catch {
        fail(id, "Could not save \(path) here.")
      }
    case let .done(id, copied, error):
      pull?.handle?.closeFile()
      pull = nil
      onDone?(id, copied, error)
    default: break
    }
    return true
  }

  /// The drag here ended before the files came: the publisher stops sending.
  func cancel(id: Int) {
    guard pull?.id == id else { return }
    send(DragOutMessage.cancel(id: id).json)
    stop()
  }

  func stop() {
    pull?.handle?.closeFile()
    pull = nil
  }

  private func write(_ data: Data) {
    guard var current = pull, let handle = current.handle, data.count <= current.left else {
      if let id = pull?.id { fail(id, "The files came in out of order.") }
      return
    }
    handle.write(data)
    current.left -= data.count
    current.received += data.count
    if current.left == 0 {
      handle.closeFile()
      current.handle = nil
    }
    // Every quarter of the window, and at each file's end, so the publisher never waits on a short file.
    if current.received - current.acked >= DragOutMessage.window / 4 || current.left == 0 {
      current.acked = current.received
      send(DragOutMessage.ack(id: current.id, received: current.received).json)
    }
    pull = current
  }

  private func fail(_ id: Int, _ error: String) {
    send(DragOutMessage.cancel(id: id).json)
    stop()
    onDone?(id, false, error)
  }
}
