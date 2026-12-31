import AppKit

/// What this window leaves for LobeHub Remote's home page: the visit, and the last picture.
extension RemoteWindow {
  func recordVisit(highPerformance: Bool) {
    RemoteHistory.shared.record(RecentEntry(deviceId: deviceId, name: window.title, highPerformance: highPerformance))
  }

  /// Taken as the window closes, before the app quits with it: a scaled JPEG takes a few milliseconds.
  func keepLastPicture() {
    guard let buffer = view.displayedPicture, let jpeg = Thumbnail.jpeg(from: buffer) else { return }
    RemoteHistory.shared.saveThumbnail(deviceId: deviceId, jpeg: jpeg)
  }
}
