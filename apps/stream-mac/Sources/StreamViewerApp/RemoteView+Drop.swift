import AppKit

/// Files dragged over the picture and dropped on it. While they are over it the window hears where
/// (onDropHover), to show what they would land in.
extension RemoteView {
  public override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { dragging(sender) }

  /// Also while the pointer stays put: AppKit sends these periodically.
  public override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { dragging(sender) }

  public override func draggingExited(_ sender: NSDraggingInfo?) { onDropHover?(nil) }

  public override func draggingEnded(_ sender: NSDraggingInfo) { onDropHover?(nil) }

  public override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    onDropHover?(nil)
    let urls = fileURLs(sender)
    guard acceptsFiles, !urls.isEmpty, let p = mapper.normalized(convert(sender.draggingLocation, from: nil)) else { return false }
    onDropFiles?(urls, p)
    return true
  }

  private func dragging(_ sender: NSDraggingInfo) -> NSDragOperation {
    guard acceptsFiles, !fileURLs(sender).isEmpty else {
      onDropHover?(nil)
      return []
    }
    // Clamped, as the drop itself is: files let go beside the picture land at its edge.
    let location = convert(sender.draggingLocation, from: nil)
    onDropHover?(mapper.normalized(location).map { ($0, location) })
    return .copy
  }

  private func fileURLs(_ sender: NSDraggingInfo) -> [URL] {
    (sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
  }
}
