import AppKit

/// What this window leaves for LobeHub Remote's home page: the visit, and the last picture.
extension RemoteWindow {
  func recordVisit(highPerformance: Bool) {
    RemoteHistory.shared.record(RecentEntry(deviceId: deviceId, name: window.title, highPerformance: highPerformance))
  }

  /// Taken as the window closes or the app quits: a scaled JPEG takes a few milliseconds. With it goes
  /// how the computer was reached, for the home page's "Last time" line.
  public func keepLastPicture() {
    if let route { RemoteHistory.shared.saveConnection(deviceId: deviceId, route: route, rttMs: rttMs) }
    guard case .display = showing, let buffer = view.displayedPicture, let jpeg = Thumbnail.jpeg(from: buffer) else { return }
    RemoteHistory.shared.saveThumbnail(deviceId: deviceId, jpeg: jpeg)
  }
}
