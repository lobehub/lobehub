import AppKit
import StreamPublisher

/// Copying between this Mac and Windows over RDP (CLIPRDR), while sync is on and this window is
/// in front: text both ways, and files both ways — a Finder copy pastes in Explorer, an Explorer
/// copy pastes in the Finder.
extension RemoteWindow {
  func syncRdpClipboard(_ client: RdpClient) {
    let board = NSPasteboard.general
    pasteboardChange = board.changeCount
    client.onText = { [weak self, weak client] text in
      guard let self, let client, self.rdp === client, self.window.isKeyWindow else { return }
      try? MacPasteboard().writeSynced(.init(bytes: Data(text.utf8), mime: .text))
      self.pasteboardChange = board.changeCount
    }
    client.onFiles = { [weak self, weak client] list in
      guard let self, let client, self.rdp === client, self.window.isKeyWindow else { return }
      self.pasteRdpFiles(list, from: client)
    }
    rdpClipboard = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self, weak client] _ in
      guard let self, let client, self.rdp === client else { return }
      self.sendCopiedText()
    }
  }

  /// Windows' copied files on this Mac's pasteboard, unless they are more than a paste should pull
  /// over the session: copying into This PC › LobeHub on Windows moves those without the clipboard.
  private func pasteRdpFiles(_ list: Data, from client: RdpClient) {
    guard let entries = RdpFileList.parse(list) else { return }
    guard RdpFileList.pasteable(entries) else {
      let cap = ByteCountFormatter.string(fromByteCount: Int64(RdpFileList.maxPaste), countStyle: .file)
      showToast(T("streaming.rdp.filesTooLarge", ["size": cap, "computer": client.clientName]), hideAfter: 8)
      return
    }
    client.pasteFiles { [weak self] pasted in
      guard let self else { return }
      // In the same turn of the main thread as the change: the timer must not offer these
      // placeholders back to Windows as a copy made here.
      self.pasteboardChange = NSPasteboard.general.changeCount
      if !pasted { self.showToast(T("streaming.rdp.filesFailed")) }
    }
  }

  /// What was copied here since the last look, offered to Windows: text, and a Finder copy's files.
  func sendCopiedText() {
    guard let rdp, rdpClipboard != nil, window.isKeyWindow else { return }
    let pasteboard = NSPasteboard.general
    let count = pasteboard.changeCount
    guard count != pasteboardChange else { return }
    pasteboardChange = count
    let board = MacPasteboard()
    guard board.readsSilently else {
      rdp.offer(text: nil, files: nil)
      showToast(T("streaming.rdp.clipboardPermission"))
      return
    }
    let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    let content = board.readSyncable()
    let text = content.flatMap { $0.mime == .text ? String(data: $0.bytes, encoding: .utf8) : nil }
    rdp.offer(text: text, files: RdpFileList.uriList(urls))
  }
}
