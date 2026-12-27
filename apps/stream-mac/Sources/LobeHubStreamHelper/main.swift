import Foundation
import StreamHelper

// LobeHub's native streaming helper. Started by the app (detached) with the socket it listens on and
// the app version it must report; see apps/desktop/src/main/modules/streaming/native.

func argument(_ flag: String) -> String? {
  guard let index = CommandLine.arguments.firstIndex(of: flag), index + 1 < CommandLine.arguments.count else { return nil }
  return CommandLine.arguments[index + 1]
}

guard let socket = argument("--socket"), let version = argument("--version") else {
  FileHandle.standardError.write(Data("usage: LobeHubStreamHelper --socket <path> --version <app version>\n".utf8))
  exit(2)
}

let gateway = GatewayAdapter(connectionId: HelperFiles.connectionId(besideSocket: socket), capabilities: nil,
                             clientVersion: version)
let runtime = HelperRuntime(
  socketPath: socket, helperVersion: version, gateway: gateway, sessions: NoSessions(),
  graceAfterAppLeaves: argument("--grace").flatMap(TimeInterval.init) ?? 120,
  exit: { code in exit(code) })

do {
  try runtime.start()
} catch HelperError.alreadyRunning {
  exit(0)
} catch {
  FileHandle.standardError.write(Data("LobeHubStreamHelper: \(error)\n".utf8))
  exit(1)
}

dispatchMain()
