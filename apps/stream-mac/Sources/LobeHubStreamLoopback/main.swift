import Foundation
import StreamHelper
import StreamProtocol
import StreamPublisher

// Test tool for the interop tests in apps/desktop .../native/__tests__: a Swift PublisherSession whose
// signaling is JSON lines on stdin/stdout, reporting what reaches it as {"event": …} lines.
//   (no flag)   publishes a synthetic VideoToolbox picture (publisherInterop.integration.test.ts)
//   --viewer    answers as a Swift ViewerSession instead (nativeViewerInterop.integration.test.ts)
//   --desktop   runs the real DesktopPublisher on this Mac's screen, with input recorded instead of
//               injected (desktopPublisher.integration.test.ts)
//   --app-standin <helper.sock>   speaks for the app on a packaged helper's socket (AppStandinMode.swift)
//   --pop-out <viewer.sock> …      pops windows out into their proxy apps (PopOutMode.swift)
//   --keys <app> <action> …        input posted to that app only (KeysMode.swift)
//   --identity                    signs and checks stream device identities (IdentityMode.swift)
//   --pair-viewer <dir> / --pair-publisher   --local-pair split over two Macs (PairMode.swift)

let output = NSLock()
func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
  output.withLock {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
  }
}

let environment = ProcessInfo.processInfo.environment
if let level = environment["LOBEHUB_RTC_LOG"].flatMap(Int32.init) { PublisherSession.log(level: level) }

if CommandLine.arguments.contains("--viewer") { runViewer() }
if CommandLine.arguments.contains("--identity") { runIdentity() }
if let index = CommandLine.arguments.firstIndex(of: "--app-standin"), index + 1 < CommandLine.arguments.count {
  runAppStandin(CommandLine.arguments[index + 1])
}
if CommandLine.arguments.contains("--probe-capture") { runCaptureProbe() }
if let index = CommandLine.arguments.firstIndex(of: "--keys") { runKeys(Array(CommandLine.arguments[(index + 1)...])) }
if let index = CommandLine.arguments.firstIndex(of: "--pop-out") { runPopOut(Array(CommandLine.arguments[(index + 1)...])) }
// The helper code run by --pair-viewer starts this executable again for these, as LobeHub Stream does.
if let index = CommandLine.arguments.firstIndex(of: "--key-tap"), index + 1 < CommandLine.arguments.count,
   let target = Int32(CommandLine.arguments[index + 1]) {
  ChildKeyTap.runChild(target: target, gestures: CommandLine.arguments.contains("--gestures"))
}
if CommandLine.arguments.contains("--key-tap-request") { ChildKeyTap.requestFromChild() }
if CommandLine.arguments.contains("--check-screen") { ScreenGrantWatcher.answerCheck() }
if CommandLine.arguments.contains("--check-permissions") { HostPermissions.answerCheck() }
if let index = CommandLine.arguments.firstIndex(of: "--pair-viewer"), index + 1 < CommandLine.arguments.count {
  runPair(viewer: CommandLine.arguments[index + 1])
}
if CommandLine.arguments.contains("--pair-publisher") { runPair(viewer: nil) }
if let index = CommandLine.arguments.firstIndex(of: "--local-pair"), index + 1 < CommandLine.arguments.count {
  runLocalPair(CommandLine.arguments[index + 1])
}

// LOBEHUB_BIND_ADDRESS=127.0.0.1 keeps ICE on loopback, which the Application Firewall leaves alone.
guard let session = PublisherSession(iceServers: [], bindAddress: environment["LOBEHUB_BIND_ADDRESS"]) else {
  FileHandle.standardError.write(Data("publisher session failed: \(PublisherSession.lastError)\n".utf8))
  exit(1)
}
session.onLocalDescription = { sdp, type in emit(["signal": ["kind": "description", "sdp": sdp, "type": type]]) }
session.onLocalCandidate = { candidate, mid in emit(["signal": ["candidate": candidate, "kind": "candidate", "mid": mid]]) }
session.onState = { state in emit(["event": ["state": state, "type": "state"]]) }

let onCommand: ([String: Any]) -> Void
if CommandLine.arguments.contains("--desktop") {
  onCommand = runDesktop(session)
} else {
  onCommand = runSynthetic(session)
}
session.start()

Thread.detachNewThread {
  while let line = readLine() {
    guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
    if let signal = object["signal"] as? [String: Any] {
      if signal["kind"] as? String == "description", let sdp = signal["sdp"] as? String, let type = signal["type"] as? String {
        session.setRemoteDescription(sdp: sdp, type: type)
      } else if let candidate = signal["candidate"] as? String, let mid = signal["mid"] as? String {
        session.addRemoteCandidate(candidate, mid: mid)
      }
    }
    if let command = object["command"] as? [String: Any] { onCommand(command) }
  }
  // The test hung up.
  session.close()
  exit(0)
}

dispatchMain()
