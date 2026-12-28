import Foundation
import Testing
@testable import StreamPublisher

/// A stand-in for lobehub-drop: prints what the real one prints and exits with its code.
private func fakeDrop(_ body: String) throws -> URL {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("lobehub-drop-\(UUID().uuidString.prefix(6))")
  try "#!/bin/sh\n\(body)\n".write(to: url, atomically: true, encoding: .utf8)
  chmod(url.path, 0o755)
  return url
}

@Test func theDropToolsAnswerSaysWhereTheFilesWent() async throws {
  let tool = try fakeDrop(#"echo "$1 $2 $3" >&2; echo '{"dropped":true,"app":"Finder"}'"#)
  defer { try? FileManager.default.removeItem(at: tool) }
  let outcome = await DropHelper.place(with: tool, files: [URL(fileURLWithPath: "/tmp/a.txt")], at: CGPoint(x: 10, y: 20))
  #expect(outcome == DropOutcome(dropped: true, app: "Finder"))
}

@Test func nothingTookTheFilesOrTheToolFailed() async throws {
  // Exit 1 with an answer: nothing under the point took them.
  let refused = try fakeDrop(#"echo '{"dropped":false,"app":"Dock"}'; exit 1"#)
  defer { try? FileManager.default.removeItem(at: refused) }
  #expect(await DropHelper.place(with: refused, files: [], at: .zero) == DropOutcome(dropped: false, app: "Dock"))
  // No answer at all (no Accessibility, a crash): not dropped, the files stay in Downloads.
  let broken = try fakeDrop("exit 3")
  defer { try? FileManager.default.removeItem(at: broken) }
  #expect(await DropHelper.place(with: broken, files: [], at: .zero) == DropOutcome(dropped: false))
}
