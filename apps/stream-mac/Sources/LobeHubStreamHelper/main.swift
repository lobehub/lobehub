import Foundation
import StreamGateway
import StreamHelper

// LobeHub's native streaming helper. Started by the app (detached) with the socket it listens on and
// the app version it must report; see apps/desktop/src/main/modules/streaming/native. It publishes
// this Mac's desktop and windows over its own Device Gateway connection on the stream-host channel.

func argument(_ flag: String) -> String? {
  guard let index = CommandLine.arguments.firstIndex(of: flag), index + 1 < CommandLine.arguments.count else { return nil }
  return CommandLine.arguments[index + 1]
}

func log(_ line: String) { FileHandle.standardError.write(Data("[stream-helper] \(line)\n".utf8)) }

guard let socket = argument("--socket"), let version = argument("--version") else {
  FileHandle.standardError.write(Data("usage: LobeHubStreamHelper --socket <path> --version <app version>\n".utf8))
  exit(2)
}

let gateway = GatewayAdapter(connectionId: HelperFiles.connectionId(besideSocket: socket),
                             capabilities: Capabilities(streaming: .init(desktop: true, simulator: false)),
                             clientVersion: version)
let sessions = HelperSessions(send: { signal in gateway.gateway?.sendStreamSignal(signal) })
sessions.log = { log($0) }
// LOBEHUB_BIND_ADDRESS=127.0.0.1 keeps ICE on loopback (tests on a Mac with the Application Firewall on).
sessions.bindAddress = ProcessInfo.processInfo.environment["LOBEHUB_BIND_ADDRESS"]
gateway.onStreamSignal = { sessions.handle($0) }
gateway.onDisconnected = { sessions.endAll(reason: "signed_out") }

let runtime = HelperRuntime(
  socketPath: socket, helperVersion: version, gateway: gateway, sessions: sessions,
  graceAfterAppLeaves: argument("--grace").flatMap(TimeInterval.init) ?? 120,
  exit: { code in exit(code) })
sessions.requestConsent = { viewerDeviceId, viewerName, credential in
  await runtime.requestConsent(viewerDeviceId: viewerDeviceId, viewerName: viewerName, credential: credential)
}

do {
  try runtime.start()
} catch HelperError.alreadyRunning {
  exit(0)
} catch {
  log("\(error)")
  exit(1)
}

dispatchMain()
