import Foundation

/// Copied files as CLIPRDR carries them (MS-RDPECLIP 2.2.5.2.3 Packed File List): a count, then
/// one FILEDESCRIPTORW of 592 bytes per file or folder, names relative to what was copied.
enum RdpFileList {
  struct Entry: Equatable {
    /// Windows' path, relative to what was copied: a backslash between its parts.
    var name: String
    var directory: Bool
    /// nil when the descriptor says nothing about it (FD_FILESIZE not set).
    var size: UInt64?
  }

  /// What Windows' copy may be at most to be offered on this Mac's pasteboard.
  static let maxPaste: UInt64 = 2_000_000_000

  private static let descriptorSize = 592
  private static let fdAttributes: UInt32 = 0x04, fdFileSize: UInt32 = 0x40
  private static let directoryAttribute: UInt32 = 0x10

  static func parse(_ data: Data) -> [Entry]? {
    let bytes = [UInt8](data)
    func u32(_ at: Int) -> UInt32 { (0..<4).reduce(0) { $0 | UInt32(bytes[at + $1]) << (8 * $1) } }
    guard bytes.count >= 4 else { return nil }
    let count = Int(u32(0))
    guard count > 0, bytes.count >= 4 + count * descriptorSize else { return nil }
    return (0..<count).map { index in
      let at = 4 + index * descriptorSize
      let flags = u32(at), attributes = u32(at + 36)
      let units = (0..<260).map { UInt16(bytes[at + 72 + 2 * $0]) | UInt16(bytes[at + 73 + 2 * $0]) << 8 }
      let name = String(decoding: units.prefix { $0 != 0 }, as: UTF16.self)
      let directory = flags & fdAttributes != 0 && attributes & directoryAttribute != 0
      let size = flags & fdFileSize != 0 ? UInt64(u32(at + 64)) << 32 | UInt64(u32(at + 68)) : nil
      return Entry(name: name, directory: directory, size: directory ? 0 : size)
    }
  }

  /// The files' total size, as far as their descriptors say.
  static func total(_ entries: [Entry]) -> UInt64 { entries.reduce(0) { $0 + ($1.size ?? 0) } }

  /// Whether Windows' copy goes on this Mac's pasteboard: something to paste, and not over the cap.
  static func pasteable(_ entries: [Entry]) -> Bool { !entries.isEmpty && total(entries) <= maxPaste }

  /// Copied file URLs as a text/uri-list for FreeRDP: one percent-encoded file:// URL per line, by
  /// path (the Finder copies reference URLs, file:///.file/id=…), with no slash after a folder,
  /// whose last part names it on Windows.
  static func uriList(_ urls: [URL]) -> String? {
    let lines = urls.compactMap { url -> String? in
      guard url.isFileURL else { return nil }
      let path = ((url as NSURL).filePathURL ?? url).standardizedFileURL.path
      guard path.count > 1 else { return nil }
      return URL(fileURLWithPath: path, isDirectory: false).absoluteString
    }
    return lines.isEmpty ? nil : lines.map { $0 + "\r\n" }.joined()
  }
}
