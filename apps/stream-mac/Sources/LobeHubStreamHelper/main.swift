import AppKit
import Foundation
import StreamGateway
import StreamHelper
import StreamLink
import StreamPublisher

// LobeHub's native streaming helper. Started by the app (detached) with the socket it listens on and
// the app version it must report; see apps/desktop/src/main/modules/streaming/native. It publishes
// this Mac's desktop and windows over its own Device Gateway connection on the stream-host channel.

func argument(_ flag: String) -> String? {
  guard let index = CommandLine.arguments.firstIndex(of: flag), index + 1 < CommandLine.arguments.count else { return nil }
  return CommandLine.arguments[index + 1]
}

// Goes to ~/Library/Logs/LobeHub/stream-helper.log (the app opens it as stderr), stamped like main.log.
nonisolated(unsafe) let logStamp: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter
}()
let logLock = NSLock()
func log(_ line: String) {
  logLock.withLock { FileHandle.standardError.write(Data("[\(logStamp.string(from: Date()))] [stream-helper] \(line)\n".utf8)) }
}

// This executable also runs as the system shortcuts' tap for a viewer window (see ChildKeyTap):
// a new process is what reads a permission allowed since the helper started.
if let target = argument("--key-tap").flatMap(Int32.init) {
  ChildKeyTap.runChild(target: target, gestures: CommandLine.arguments.contains("--gestures"))
}
if CommandLine.arguments.contains("--key-tap-request") { ChildKeyTap.requestFromChild() }
if let file = argument("--keep-dock") { DockKeeper.runChild(file: file) }
if CommandLine.arguments.contains("--check-screen") { ScreenGrantWatcher.answerCheck() }
if CommandLine.arguments.contains("--check-permissions") { HostPermissions.answerCheck() }

guard let socket = argument("--socket"), let version = argument("--version") else {
  FileHandle.standardError.write(Data("usage: LobeHubStreamHelper --socket <path> --version <app version>\n".utf8))
  exit(2)
}

let gateway = GatewayAdapter(connectionId: HelperFiles.connectionId(besideSocket: socket),
                             capabilities: Capabilities(streaming: .init(desktop: true, simulator: false)),
                             clientVersion: version)
// The runtime exists only after the sessions; their callbacks reach it through this box.
final class RuntimeBox: @unchecked Sendable { var runtime: HelperRuntime? }
let box = RuntimeBox()
// A Screen Recording grant reaches only a new process: once a fresh one has it, this helper makes way.
let screenGrant = ScreenGrantWatcher(check: { ScreenGrantWatcher.freshCheck(executable: Bundle.main.executableURL!) })
// A viewer may ask for this Mac's Dock to stay shown; the file remembers it until the Dock hides again.
let dockFile = (socket as NSString).deletingLastPathComponent + "/dock-shown"
let dockKeeper = DockAutoHide.system == nil ? nil : DockKeeper(hold: DockKeeper.child(executable: Bundle.main.executableURL!, file: dockFile))
let sessions = HelperSessions(send: { signal in gateway.gateway?.sendStreamSignal(signal) }, makeOptions: {
  var options = DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) },
                                        onPermissionNeeded: { permission in
                                          if permission == "screen" { screenGrant.refused() }
                                          box.runtime?.reportPermissionNeeded(permission)
                                        })
  // Files a viewer lets go on a window or the desktop land there, as dragging them would.
  if let drop = DropHelper.bundled { options.place = { files, point in await DropHelper.place(with: drop, files: files, at: point) } }
  options.showDock = dockKeeper?.viewer()
  return options
})
sessions.log = { log($0) }
// LOBEHUB_BIND_ADDRESS=127.0.0.1 keeps ICE on loopback (tests on a Mac with the Application Firewall on).
sessions.bindAddress = ProcessInfo.processInfo.environment["LOBEHUB_BIND_ADDRESS"]
// Viewing: viewer apps attach on viewer.sock beside the app's socket and open other Macs through it.
let viewers = HelperViewers(send: { signal in gateway.gateway?.sendStreamSignal(signal) })
viewers.log = { log($0) }
viewers.bindAddress = sessions.bindAddress
gateway.onStreamSignal = { delivery in
  if viewers.owns(delivery.sessionId) { viewers.handle(delivery) } else { sessions.handle(delivery) }
}
// Back from sleep, or on a network again: the gateway socket may be dead without knowing it yet,
// and a viewer's open sent on it would be lost until its heartbeats run out.
let wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil,
                                                                     queue: nil) { _ in gateway.gateway?.reconnectNow() }
gateway.onDisconnected = {
  sessions.endAll(reason: "signed_out")
  viewers.endAll(reason: "signed_out")
}
// The permissions window LobeHub's device settings open; its states come from a new process each time.
let checklist = HostChecklistWindow(check: { HostPermissions.fresh(executable: Bundle.main.executableURL!) })
checklist.allow = { box.runtime?.reportPermissionNeeded($0) }
let localNetworkDenied: @Sendable () -> Void = {
  DispatchQueue.main.async { checklist.localNetworkDenied = true }
  box.runtime?.reportLocalNetworkDenied()
}
sessions.onLocalNetworkDenied = localNetworkDenied
viewers.onLocalNetworkDenied = localNetworkDenied
viewers.onAllowSystemKeys = { box.runtime?.reportPermissionNeeded($0) }
// Warnings and up: libjuice reports a send macOS refused (Local Network privacy) only there.
PublisherSession.log(level: 3, onLine: {
  sessions.libraryLogged($0)
  viewers.libraryLogged($0)
})

let runtime = HelperRuntime(
  socketPath: socket, helperVersion: version, gateway: gateway, sessions: sessions,
  graceAfterAppLeaves: argument("--grace").flatMap(TimeInterval.init) ?? 120,
  peers: PeerCheck.forThisProcess(),
  ending: { viewers.endAll(reason: $0) },
  exit: { code in exit(code) })
box.runtime = runtime
screenGrant.onGranted = {
  log("Screen Recording allowed; a new helper takes over")
  runtime.makeWay()
}
let menuBar = HelperMenuBar(disconnect: { runtime.endSession($0) }, takeBack: { runtime.takeBackWindows() })
runtime.onIndicator = { indicator in DispatchQueue.main.async { menuBar.show(indicator) } }
sessions.requestConsent = { viewerDeviceId, viewerName, credential, identity, onCode in
  await runtime.requestConsent(viewerDeviceId: viewerDeviceId, viewerName: viewerName, credential: credential,
                               identity: identity, onCode: onCode)
}
sessions.requestSimulatorConsent = { viewerDeviceId, viewerName, identity, showCode in
  await runtime.requestConsent(viewerDeviceId: viewerDeviceId, viewerName: viewerName, credential: nil, identity: identity,
                               scope: "simulator", onCode: showCode).granted
}
sessions.requestPairConsent = { viewerDeviceId, viewerName, identity, showCode in
  await runtime.requestConsent(viewerDeviceId: viewerDeviceId, viewerName: viewerName, credential: nil, identity: identity,
                               scope: "pair", onCode: showCode)
}
// The app signs this Mac's descriptions for both roles; the runtime keeps the peers' keys.
sessions.identity = runtime
viewers.identity = runtime

let viewerSocket = (socket as NSString).deletingLastPathComponent + "/viewer.sock"
// The viewer template sits beside this helper in LobeHub.app/Contents/Helpers.
let template = ProcessInfo.processInfo.environment["LOBEHUB_REMOTE_TEMPLATE"].map { URL(fileURLWithPath: $0) }
  ?? Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("LobeHub Remote.app")
let proxies = ProxyApps(
  template: template,
  root: ProcessInfo.processInfo.environment["LOBEHUB_REMOTE_APPS"].map { URL(fileURLWithPath: $0) } ?? ProxyApps.defaultRoot,
  registry: URL(fileURLWithPath: (socket as NSString).deletingLastPathComponent).appendingPathComponent("proxy-apps.json"),
  viewerSocket: viewerSocket)
// An update waits for the Macs shown here too, not only for the viewers of this one.
runtime.isViewing = { viewers.isShowing }
viewers.onShowingChanged = { runtime.viewingChanged() }
// Macs that allowed this device from now on let its viewer apps in without asking.
viewers.credential = { runtime.viewerCredential(for: $0) }
viewers.onCredential = { runtime.saveViewerCredential(deviceId: $0, credential: $1) }
// After an update, the viewer apps not open now get the new viewer (an open one on its next open).
DispatchQueue.global(qos: .utility).async { proxies.refreshStale() }
runtime.onShowPermissions = { locale in DispatchQueue.main.async { checklist.show(locale: locale) } }
// LobeHub's consent panels, drawn here natively; the app decides what they say and mean.
let consentPanels = ConsentPanels()
consentPanels.answer = { id, choice in runtime.answerConsentPanel(id, choice: choice) }
runtime.onConsentPanel = { command in DispatchQueue.main.async { consentPanels.handle(command) } }
/// Makes (or refreshes) another computer's viewer app and opens it. `rdp`: straight into High
/// Performance (a running viewer hears it as a notification; a launch would not reach it).
/// `retrust`: compare digits with that Mac and trust its changed key again (the Portal's button).
@Sendable func openViewer(_ deviceId: String, name: String, relayOnly: Bool, udid: String?, rdp: Bool = false, retrust: Bool = false) {
  DispatchQueue.main.async {
    do {
      let app = try proxies.ensure(.init(deviceId: deviceId, macName: name))
      if let identifier = Bundle(url: app)?.bundleIdentifier,
         !NSRunningApplication.runningApplications(withBundleIdentifier: identifier).isEmpty {
        // Open already: it shows the Simulator asked for, or goes to High Performance.
        if let udid {
          DistributedNotificationCenter.default().postNotificationName(
            Notification.Name("com.lobehub.remote.select"), object: identifier, userInfo: ["udid": udid], deliverImmediately: true)
        }
        if rdp {
          DistributedNotificationCenter.default().postNotificationName(
            Notification.Name("com.lobehub.remote.rdp"), object: identifier, userInfo: nil, deliverImmediately: true)
        }
        if retrust {
          DistributedNotificationCenter.default().postNotificationName(
            Notification.Name("com.lobehub.remote.retrust"), object: identifier, userInfo: nil, deliverImmediately: true)
        }
      }
      let configuration = NSWorkspace.OpenConfiguration()
      configuration.arguments = (relayOnly ? ["--relay-only"] : []) + (udid.map { ["--udid", $0] } ?? []) + (rdp ? ["--rdp"] : [])
        + (retrust ? ["--retrust"] : [])
      configuration.activates = true
      NSWorkspace.shared.openApplication(at: app, configuration: configuration) { _, error in
        if let error { log("could not open the viewer of \(name): \(error.localizedDescription)") }
      }
    } catch {
      log("could not make the viewer of \(name): \(error)")
    }
  }
}
runtime.onOpenViewer = { deviceId, name, relayOnly, udid, retrust in
  openViewer(deviceId, name: name, relayOnly: relayOnly, udid: udid, retrust: retrust)
}
// LobeHub Remote's home page: the person's computers, read with the sign-in LobeHub hands over.
let homeFeed = HomeFeed()
viewers.home = homeFeed
// The viewers' Mac login passwords, kept in the person's Vault with the same sign-in.
let unlockVault = UnlockVault()
viewers.vault = unlockVault
runtime.onGatewayConfig = { homeFeed.setConfig($0); unlockVault.setConfig($0) }
viewers.onOpenViewer = { deviceId, name, rdp in openViewer(deviceId, name: name, relayOnly: false, udid: nil, rdp: rdp) }
// Pairing from LobeHub Remote runs in the app; the pages follow it and see which computers are paired.
viewers.onPairStart = { runtime.startPair(deviceId: $0) }
viewers.onPairCancel = { runtime.cancelPair(sessionId: $0) }
runtime.onPairState = { deviceId, sessionId, stage, code, reason in
  homeFeed.pairState(deviceId: deviceId, sessionId: sessionId, stage: stage, code: code, reason: reason)
}
runtime.onCredentialsChanged = { homeFeed.setPaired($0) }
viewers.onPopOut = { request in
  DispatchQueue.main.async {
    do {
      let spec = ProxyApps.Spec(deviceId: request.deviceId, macName: request.macName, bundleId: request.bundleId,
                                appName: request.appName, icon: request.icon)
      let identifier = ProxyApps.bundleIdentifier(spec)
      if !NSRunningApplication.runningApplications(withBundleIdentifier: identifier).isEmpty {
        // Already open: it takes the window as it is (remaking it under a running copy would not).
        DistributedNotificationCenter.default().postNotificationName(
          .init("com.lobehub.remote.pop-out"), object: identifier,
          userInfo: ["windowId": request.windowId, "x": request.at.map { Double($0.x) } ?? .nan, "y": request.at.map { Double($0.y) } ?? .nan],
          deliverImmediately: true)
        return
      }
      let app = try proxies.ensure(spec)
      let configuration = NSWorkspace.OpenConfiguration()
      configuration.arguments = ["--window", "\(request.windowId)"] + (request.at.map { ["--at", "\($0.x),\($0.y)"] } ?? [])
      configuration.activates = true
      NSWorkspace.shared.openApplication(at: app, configuration: configuration) { _, error in
        if let error { log("could not open \(spec.displayName): \(error.localizedDescription)") }
      }
    } catch {
      log("could not make the app for \(request.appName): \(error)")
    }
  }
}
let viewerServer: FrameServer
do {
  try runtime.start()
  // Killed together with the process keeping the Dock shown, the last helper left it that way.
  DockKeeper.settle(file: dockFile)
  let peers = PeerCheck.forThisProcess()
  viewerServer = try FrameServer(path: viewerSocket, queue: viewers.queue, admit: { peers.allows(socket: $0, cdhashes: proxies.cdhashes) }) { viewers.attach($0) }
  // LobeHub Remote (the template in LobeHub.app) finds this helper's viewer socket here.
  if let host = HelperEndpoint.host(of: Bundle.main.bundleURL) { HelperEndpoint.write(viewerSocket: viewerSocket, host: host) }
} catch HelperError.alreadyRunning {
  exit(0)
} catch {
  log("\(error)")
  exit(1)
}

// An accessory app (LSUIElement in the bundle): no Dock icon, but a menu bar item when needed.
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
application.run()
