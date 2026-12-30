import CRdp
import Foundation
import Testing
@testable import StreamViewerApp

/// Copied files through FreeRDP's own clipboard pieces, no server needed: the list Windows is sent
/// for a Finder copy, and what a FILECONTENTS request for one of its files is answered with.
struct RdpFileListTests {
  private func copied() throws -> (root: URL, file: URL, folder: URL) {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("lh-rdp-files-\(UUID().uuidString)")
    let folder = root.appendingPathComponent("Holiday Photos", isDirectory: true)
    try FileManager.default.createDirectory(at: folder.appendingPathComponent("Day 1"), withIntermediateDirectories: true)
    try Data(repeating: 7, count: 3000).write(to: folder.appendingPathComponent("Day 1/海边.jpg"))
    try Data("hello".utf8).write(to: folder.appendingPathComponent("notes #1.txt"))
    let file = root.appendingPathComponent("Report 100%.pdf")
    try Data("report body".utf8).write(to: file)
    return (root, file, folder)
  }

  private func list(_ uris: String) -> Data? {
    var length: UInt32 = 0
    guard let packed = lh_rdp_file_list(uris, &length) else { return nil }
    defer { free(packed) }
    return Data(bytes: packed, count: Int(length))
  }

  @Test func aFinderCopyBecomesOneURLPerLineByPathWithoutAFoldersSlash() throws {
    let (root, file, folder) = try copied()
    defer { try? FileManager.default.removeItem(at: root) }
    let uris = try #require(RdpFileList.uriList([file, URL(fileURLWithPath: folder.path, isDirectory: true), URL(string: "https://lobehub.com")!]))
    #expect(uris.hasSuffix("\r\n"))
    let lines = uris.split(separator: "\r\n").map(String.init)
    #expect(lines.count == 2)
    #expect(lines[0].hasPrefix("file:///") && lines[0].hasSuffix("/Report%20100%25.pdf"))
    #expect(lines[1].hasSuffix("/Holiday%20Photos"))
    #expect(RdpFileList.uriList([]) == nil)
  }

  @Test func windowsIsSentEveryFileAndFolderWithPathsRelativeToTheCopy() throws {
    let (root, file, folder) = try copied()
    defer { try? FileManager.default.removeItem(at: root) }
    let uris = try #require(RdpFileList.uriList([file, folder]))
    let packed = try #require(list(uris))
    let entries = try #require(RdpFileList.parse(packed))
    #expect(entries.first == .init(name: "Report 100%.pdf", directory: false, size: 11))
    #expect(entries.contains(.init(name: "Holiday Photos", directory: true, size: 0)))
    #expect(entries.contains(.init(name: "Holiday Photos\\Day 1", directory: true, size: 0)))
    #expect(entries.contains(.init(name: "Holiday Photos\\Day 1\\海边.jpg", directory: false, size: 3000)))
    #expect(entries.contains(.init(name: "Holiday Photos\\notes #1.txt", directory: false, size: 5)))
    #expect(entries.count == 5)
    #expect(RdpFileList.total(entries) == 3016)
  }

  @Test func windowsReadsAFilesSizeAndContentsByItsIndexInTheList() throws {
    let (root, file, folder) = try copied()
    defer { try? FileManager.default.removeItem(at: root) }
    let uris = try #require(RdpFileList.uriList([file, folder]))
    let packed = try #require(list(uris))
    let entries = try #require(RdpFileList.parse(packed))
    #expect(lh_rdp_file_contents(uris, 0, true, 0, 0, nil) == 11)
    var buffer = [UInt8](repeating: 0, count: 64)
    #expect(lh_rdp_file_contents(uris, 0, false, 7, 64, &buffer) == 4)
    #expect(String(decoding: buffer.prefix(4), as: UTF8.self) == "body")
    // A file inside the copied folder, at the index the list gave it.
    let photo = try #require(entries.firstIndex { $0.name.hasSuffix("海边.jpg") })
    #expect(lh_rdp_file_contents(uris, UInt32(photo), true, 0, 0, nil) == 3000)
    #expect(lh_rdp_file_contents(uris, UInt32(photo), false, 2990, 64, &buffer) == 10)
    #expect(buffer.prefix(10).allSatisfy { $0 == 7 })
    // No such entry.
    #expect(lh_rdp_file_contents(uris, 99, true, 0, 0, nil) == -1)
  }

  @Test func windowsCopyIsPastedHereOnlyUpToTheCap() {
    let small = [RdpFileList.Entry(name: "a", directory: false, size: 10), .init(name: "d", directory: true, size: 0)]
    #expect(RdpFileList.pasteable(small))
    #expect(!RdpFileList.pasteable([]))
    let large = [RdpFileList.Entry(name: "a", directory: false, size: RdpFileList.maxPaste), .init(name: "b", directory: false, size: 1)]
    #expect(!RdpFileList.pasteable(large))
    // A size Windows did not say counts as nothing: the paste then reads it.
    #expect(RdpFileList.pasteable([.init(name: "a", directory: false, size: nil)]))
  }

  @Test func aBrokenListIsNotRead() {
    #expect(RdpFileList.parse(Data()) == nil)
    #expect(RdpFileList.parse(Data([1, 0, 0, 0, 0, 0])) == nil)
    #expect(RdpFileList.parse(Data([0, 0, 0, 0])) == nil)
  }
}
