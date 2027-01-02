import AppKit
import StreamProtocol

/// Files dropped on the Remote Desktop picture: copied into this PC's transfer folder, which
/// Windows has as This PC › LobeHub for the whole session, then dropped from there where they were
/// let go (rdp-drop): the desktop, an Explorer folder or an app. The stream's own drop stays as it is.
extension RemoteWindow {
  /// The transfer folder, made before connecting so the drive is there from the start; nil when it
  /// cannot be made (the session goes without it).
  func rdpTransferFolder() -> URL? {
    let folder = RdpTransfer.folder(deviceId: deviceId)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      return folder
    } catch {
      Self.log.error("rdp: no transfer folder: \(error.localizedDescription, privacy: .public)")
      return nil
    }
  }

  func copyForRdp(_ urls: [URL], at point: CGPoint) {
    guard let client = rdp, let first = urls.first else { return }
    // Taken now, as the pointer's own input maps it: the copy can take a while.
    let target = RdpClient.pixel(point.x, point.y, in: client.size)
    guard let folder = rdpTransferFolder() else {
      showToast(T("streaming.rdp.copyFailed", ["name": first.lastPathComponent, "reason": ""]))
      return
    }
    showToast(urls.count == 1 ? T("streaming.rdp.copying", ["name": first.lastPathComponent])
                              : T("streaming.rdp.copyingMany", ["count": "\(urls.count)"]), hideAfter: nil)
    // Off the main thread: a folder of photos takes a while. Copies, never moves.
    DispatchQueue.global(qos: .userInitiated).async {
      let result = Result { try RdpTransfer.copy(urls, into: folder) }
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        switch result {
        case let .success(names): self.dropOverRdp(names, at: target, client: client)
        case let .failure(error):
          self.showToast(T("streaming.rdp.copyFailed", ["name": first.lastPathComponent, "reason": error.localizedDescription]), hideAfter: 8)
        }
      }
    }
  }

  /// Asks the PC to drop the copies where they were let go. Without a picture yet, a name Windows
  /// could not open there or an answer in time (an older PC), it says where the copies are instead.
  private func dropOverRdp(_ names: [String], at target: RdpClient.Pixel?, client: RdpClient) {
    let computer = client.clientName
    guard rdp === client, let target, !names.isEmpty, names.count <= ControlMessage.RdpDrop.maxNames,
          names.allSatisfy(ControlMessage.RdpDrop.isDropName) else {
      showRdpDropNotice(names, dropped: false, computer: computer)
      return
    }
    let id = rdpDrops.start(names, computer: computer, at: Date())
    link.send(.rdpDrop(.init(id: id, names: names, x: Int(target.x), y: Int(target.y))))
    DispatchQueue.main.asyncAfter(deadline: .now() + RdpDrops.answerWait) { [weak self] in
      guard let self, let drop = self.rdpDrops.finish(id) else { return }
      self.showRdpDropNotice(drop.names, dropped: false, computer: drop.computer)
    }
  }

  func rdpDropped(_ answer: ControlMessage.RdpDropped) {
    guard let drop = rdpDrops.finish(answer.id) else { return }
    if let error = answer.error { Self.log.error("rdp: drop not done: \(error, privacy: .public)") }
    showRdpDropNotice(drop.names, dropped: answer.dropped, computer: drop.computer)
  }

  private func showRdpDropNotice(_ names: [String], dropped: Bool, computer: String) {
    let text = RdpDropNotice.text(names: names, dropped: dropped, pc: window.title, computer: computer)
    showToast(T(text.key, text.values), hideAfter: dropped ? 4 : 8)
  }
}
