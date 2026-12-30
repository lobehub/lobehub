import Foundation
import StreamProtocol

/// The picture limits chosen for one Mac (how good the way there is differs per Mac), kept across
/// windows; a value the menu no longer offers reads as automatic.
public struct QualityPreference {
  private let defaults: UserDefaults
  private let key: String

  public init(defaults: UserDefaults = .standard, deviceId: String) {
    self.defaults = defaults
    key = "lobehub.streaming.quality.\(deviceId)"
  }

  public func read() -> StreamQuality {
    let stored = defaults.dictionary(forKey: key) ?? [:]
    func offered(_ name: String, _ options: [Int]) -> Int? { (stored[name] as? Int).flatMap { options.contains($0) ? $0 : nil } }
    return StreamQuality(maxBitrate: offered("maxBitrate", ViewerToolbarState.bitrates),
                         maxShortSide: offered("maxShortSide", ViewerToolbarState.resolutions),
                         scale: offered("scale", ViewerToolbarState.scales))
  }

  public func write(_ quality: StreamQuality) {
    var set: [String: Int] = [:]
    if let v = quality.maxBitrate { set["maxBitrate"] = v }
    if let v = quality.maxShortSide { set["maxShortSide"] = v }
    if let v = quality.scale { set["scale"] = v }
    if set.isEmpty { defaults.removeObject(forKey: key) } else { defaults.set(set, forKey: key) }
  }
}
