import Foundation
import Testing
@testable import StreamViewerApp

struct RdpTransferTests {
  private func temporary() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lh-rdp-transfer-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  @Test func eachPCHasItsOwnTransferFolderUnderApplicationSupport() {
    let base = URL(fileURLWithPath: "/tmp/support")
    #expect(RdpTransfer.folder(deviceId: "abc-123", base: base).path == "/tmp/support/LobeHub Remote/Transfer/abc-123")
    // An id never climbs out of the folder.
    #expect(RdpTransfer.folder(deviceId: "../../etc", base: base).path == "/tmp/support/LobeHub Remote/Transfer/------etc")
    #expect(RdpTransfer.safe("..") == "device")
  }

  @Test func aTakenNameGetsTheFindersNextNumber() {
    let taken: Set = ["Report.pdf", "Report 2.pdf", "Photos", ".env"]
    #expect(RdpTransfer.unique("Notes.txt") { taken.contains($0) } == "Notes.txt")
    #expect(RdpTransfer.unique("Report.pdf") { taken.contains($0) } == "Report 3.pdf")
    #expect(RdpTransfer.unique("Photos") { taken.contains($0) } == "Photos 2")
    #expect(RdpTransfer.unique(".env") { taken.contains($0) } == ".env 2")
    #expect(RdpTransfer.unique("archive.tar.gz") { $0 == "archive.tar.gz" } == "archive.tar 2.gz")
  }

  @Test func droppedFilesAndFoldersAreCopiedNotMovedUnderNamesOfTheirOwn() throws {
    let source = try temporary(), target = try temporary().appendingPathComponent("PC")
    defer { try? FileManager.default.removeItem(at: source.deletingLastPathComponent()) }
    let file = source.appendingPathComponent("Report.pdf")
    try Data("one".utf8).write(to: file)
    let folder = source.appendingPathComponent("Photos")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try Data("two".utf8).write(to: folder.appendingPathComponent("a.jpg"))
    #expect(try RdpTransfer.copy([file, folder], into: target) == ["Report.pdf", "Photos"])
    #expect(try RdpTransfer.copy([file], into: target) == ["Report 2.pdf"])
    #expect(FileManager.default.fileExists(atPath: file.path))
    #expect(try String(contentsOf: target.appendingPathComponent("Report 2.pdf"), encoding: .utf8) == "one")
    #expect(try String(contentsOf: target.appendingPathComponent("Photos/a.jpg"), encoding: .utf8) == "two")
  }
}
