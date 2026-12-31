import Foundation

/// Files dropped on the Remote Desktop picture: copied (never moved) into this PC's transfer
/// folder, which Windows has as the drive This PC › LobeHub for the whole session.
enum RdpTransfer {
  /// ~/Library/Application Support/LobeHub Remote/Transfer/<device>, one folder per PC.
  static func folder(deviceId: String, base: URL? = nil) -> URL {
    let support = base ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return support.appendingPathComponent("LobeHub Remote", isDirectory: true)
      .appendingPathComponent("Transfer", isDirectory: true)
      .appendingPathComponent(safe(deviceId), isDirectory: true)
  }

  /// The device id as one folder name: no path separators or dots of its own to climb out with.
  static func safe(_ deviceId: String) -> String {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    let name = String(deviceId.unicodeScalars.map { allowed.contains($0) ? Character($0) : "-" })
    return name.trimmingCharacters(in: CharacterSet(charactersIn: "-")).isEmpty ? "device" : name
  }

  /// `name`, or as the Finder names a copy when it is taken: "Report 2.pdf", "Report 3.pdf", "Photos 2".
  static func unique(_ name: String, taken: (String) -> Bool) -> String {
    guard taken(name) else { return name }
    let dot = name.lastIndex(of: ".").flatMap { $0 == name.startIndex ? nil : $0 }
    let stem = dot.map { String(name[..<$0]) } ?? name
    let ext = dot.map { String(name[$0...]) } ?? ""
    var n = 2
    while taken("\(stem) \(n)\(ext)") { n += 1 }
    return "\(stem) \(n)\(ext)"
  }

  /// Copies `items` (files or folders) into `folder`, creating it, each under a name of its own
  /// there. Returns the names given, in order; stops at the first that fails.
  static func copy(_ items: [URL], into folder: URL, fileManager: FileManager = .default) throws -> [String] {
    try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
    var names: [String] = []
    for item in items {
      let name = unique(item.lastPathComponent) { fileManager.fileExists(atPath: folder.appendingPathComponent($0).path) }
      try fileManager.copyItem(at: item, to: folder.appendingPathComponent(name))
      names.append(name)
    }
    return names
  }
}
