import AppKit
import Foundation
import StreamProtocol

/// The publisher's side of files dragged out of the picture (DragOut.swift). A drag on this Mac
/// carries its files on the drag pasteboard; one that started after the viewer last pressed the
/// left button, while it still holds it, is the drag its pointer took out of the window.
final class DragOutSender {
  /// What the drag pasteboard holds, read where the publisher runs.
  struct Drag {
    var changeCount: () -> Int
    /// The file URLs on the drag pasteboard.
    var files: () -> [URL]
    /// Ends the drag on this Mac (Esc): the viewer's own drag carries the files on.
    var cancel: () -> Void
  }

  private let queue: DispatchQueue
  private let drag: Drag
  private let allowed: () -> Bool
  private let send: (Data, _ binary: Bool) -> Void
  private var pressedAt: Int?

  private struct Entry { let url: URL; let path: String; let size: Int; let folder: Bool }
  private final class Outgoing {
    let id: Int
    var entries: [Entry]
    var handle: FileHandle?
    var left = 0
    var sent = 0
    var acked = 0
    init(id: Int, entries: [Entry]) { self.id = id; self.entries = entries }
  }
  private var current: Outgoing?

  init(queue: DispatchQueue, drag: Drag = .pasteboard, allowed: @escaping () -> Bool, send: @escaping (Data, Bool) -> Void) {
    self.queue = queue; self.drag = drag; self.allowed = allowed; self.send = send
  }

  /// The viewer pressed or let go of the left button here.
  func pressed(_ down: Bool) {
    let count = drag.changeCount()
    queue.async { self.pressedAt = down ? count : nil }
  }

  func onMessage(_ data: Data) {
    guard let message = DragOutMessage.parse(data) else { return }
    queue.async { self.handle(message) }
  }

  func close() { queue.async { self.stop() } }

  private func handle(_ message: DragOutMessage) {
    switch message {
    case let .pull(id):
      stop()
      guard allowed(), let pressedAt, drag.changeCount() != pressedAt else { return reply(.pulled(id: id, items: [])) }
      let urls = drag.files()
      guard !urls.isEmpty else { return reply(.pulled(id: id, items: [])) }
      drag.cancel()
      var entries: [Entry] = []
      var items: [DragOutMessage.Item] = []
      for url in urls {
        let name = url.lastPathComponent
        guard DragOutMessage.isName(name) else { continue }
        let before = entries.count
        Self.walk(url, path: name, into: &entries)
        guard entries.count > before else { continue }
        let top = entries[before]
        items.append(.init(name: name, size: entries[before...].reduce(0) { $0 + $1.size }, folder: top.folder))
        if entries.count >= DragOutMessage.maxItems { break }
      }
      reply(.pulled(id: id, items: items))
      guard !items.isEmpty else { return }
      current = Outgoing(id: id, entries: entries)
      pump()
    case let .ack(id, received):
      guard let item = current, item.id == id else { return }
      item.acked = max(item.acked, received)
      pump()
    case let .cancel(id):
      if current?.id == id { stop() }
    default: break
    }
  }

  /// A file, or a folder and all under it, as entries with paths under the drag's item.
  private static func walk(_ url: URL, path: String, into entries: inout [Entry]) {
    let keys: Set<URLResourceKey> = [.isDirectoryKey, .fileSizeKey, .isSymbolicLinkKey]
    guard let values = try? url.resourceValues(forKeys: keys), values.isSymbolicLink != true else { return }
    if values.isDirectory == true {
      entries.append(Entry(url: url, path: path, size: 0, folder: true))
      let children = (try? FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: Array(keys))) ?? []
      for child in children.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
        guard entries.count < DragOutMessage.maxItems, DragOutMessage.isName(child.lastPathComponent) else { continue }
        walk(child, path: path + "/" + child.lastPathComponent, into: &entries)
      }
    } else {
      entries.append(Entry(url: url, path: path, size: values.fileSize ?? 0, folder: false))
    }
  }

  /// Sends what the window lets ahead: the next entry's header, then its bytes in chunks.
  private func pump() {
    guard let item = current else { return }
    while item.sent - item.acked < DragOutMessage.window {
      if item.handle == nil || item.left == 0 {
        item.handle?.closeFile()
        item.handle = nil
        guard !item.entries.isEmpty else { return finish(item, copied: true, error: nil) }
        let entry = item.entries.removeFirst()
        if entry.folder {
          reply(.file(id: item.id, path: entry.path, size: 0, folder: true))
          continue
        }
        guard let handle = try? FileHandle(forReadingFrom: entry.url) else {
          return finish(item, copied: false, error: "Could not read \(entry.path).")
        }
        reply(.file(id: item.id, path: entry.path, size: entry.size, folder: false))
        item.handle = handle
        item.left = entry.size
        if entry.size == 0 { continue }
      }
      guard let handle = item.handle else { return }
      let chunk = handle.readData(ofLength: min(DragOutMessage.chunkBytes, item.left))
      guard !chunk.isEmpty else { return finish(item, copied: false, error: "A file changed while it was sent.") }
      send(chunk, true)
      item.left -= chunk.count
      item.sent += chunk.count
    }
  }

  private func finish(_ item: Outgoing, copied: Bool, error: String?) {
    item.handle?.closeFile()
    current = nil
    reply(.done(id: item.id, copied: copied, error: error))
  }

  private func stop() {
    current?.handle?.closeFile()
    current = nil
  }

  private func reply(_ message: DragOutMessage) { send(message.json, false) }
}

extension DragOutSender.Drag {
  static var pasteboard: DragOutSender.Drag { DragOutSender.Drag(
    changeCount: { NSPasteboard(name: .drag).changeCount },
    files: {
      (NSPasteboard(name: .drag).readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
    },
    cancel: {
      for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: down)
        event?.post(tap: .cghidEventTap)
      }
    }) }
}
