import Darwin
import Foundation
import StreamHelper

// --app-standin <helper.sock>: speaks for LobeHub on a running helper's socket, the way the app's
// supervisor does, so a packaged and signed helper can be driven where no LobeHub build runs (the
// two-Mac test). Signed by the helper's team it is admitted like the app. From the environment:
// STANDIN_VERSION (the helper's --version), and STANDIN_GATEWAY_URL, STANDIN_TOKEN, STANDIN_USER,
// STANDIN_DEVICE for the sign-in; STANDIN_OPEN_VIEWER="<deviceId>|<name>[|<udid>]" asks for that Mac's viewer app
// (at that Simulator)
// once the gateway is ready. Every consent request is granted. Reports what the helper says as
// {"event": …} lines; stdin closing stops the helper.

func runAppStandin(_ socketPath: String) -> Never {
  let env = ProcessInfo.processInfo.environment
  var fd: Int32 = -1
  for _ in 0..<100 {
    fd = socket(AF_UNIX, SOCK_STREAM, 0)
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { raw in
      let bytes = Array(socketPath.utf8.prefix(raw.count - 1))
      raw.copyBytes(from: bytes + [0])
    }
    let connected = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    if connected == 0 { break }
    close(fd)
    fd = -1
    usleep(100_000)
  }
  guard fd >= 0 else {
    emit(["event": ["type": "error", "message": "no helper on \(socketPath)"]])
    exit(1)
  }
  let lock = NSLock()
  func send(_ message: AppToHelper) {
    guard var data = try? JSONEncoder().encode(message) else { return }
    data.append(0x0A)
    lock.withLock { _ = data.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) } }
  }
  send(.hello(appVersion: env["STANDIN_VERSION"] ?? "0.0.0", protocol: HelperProtocol.version))
  if let url = env["STANDIN_GATEWAY_URL"], let token = env["STANDIN_TOKEN"], let user = env["STANDIN_USER"], let device = env["STANDIN_DEVICE"] {
    send(.gateway(HelperGatewayConfig(deviceId: device, gatewayUrl: url, serverUrl: env["STANDIN_SERVER_URL"] ?? url, token: token, userId: user)))
  }
  Thread.detachNewThread {
    var openedViewer = false
    var buffer = Data()
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
      let n = read(fd, &chunk, chunk.count)
      if n <= 0 { emit(["event": ["type": "helper-gone"]]); exit(0) }
      buffer.append(contentsOf: chunk[0..<n])
      while let newline = buffer.firstIndex(of: 0x0A) {
        let line = buffer[buffer.startIndex..<newline]
        buffer.removeSubrange(buffer.startIndex...newline)
        if let object = try? JSONSerialization.jsonObject(with: line) { emit(["event": ["type": "helper", "message": object]]) }
        switch try? JSONDecoder().decode(HelperToApp.self, from: line) {
        case let .consentRequest(requestId, _, _, _, _, _):
          send(.consentResult(requestId: requestId, granted: true, credential: nil))
        case .gatewayStatus(ready: true):
          if let target = env["STANDIN_OPEN_VIEWER"], !openedViewer {
            openedViewer = true
            let parts = target.split(separator: "|", maxSplits: 2).map(String.init)
            send(.openViewer(deviceId: parts[0], name: parts.count > 1 ? parts[1] : parts[0], relayOnly: nil,
                             udid: parts.count > 2 ? parts[2] : nil))
          }
        default: break
        }
      }
    }
  }
  while readLine() != nil {}
  send(.stop)
  usleep(200_000)
  exit(0)
}
