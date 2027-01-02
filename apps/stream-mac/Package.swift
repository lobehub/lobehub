// swift-tools-version: 6.0
import PackageDescription

/// libdatachannel is built into vendor/ by scripts/build-libdatachannel.sh (pinned to the version the
/// legacy Electron path uses), statically with its dependencies and OpenSSL, so what links it runs on
/// any Mac.
let vendor = Context.packageDirectory + "/vendor/libdatachannel"

let rtcHeaders: [SwiftSetting] = [.unsafeFlags(["-Xcc", "-I" + vendor + "/include"])]
let rtcLibrary: [LinkerSetting] = [
  .unsafeFlags(["-L" + vendor + "/lib"]),
  .linkedLibrary("juice"), .linkedLibrary("srtp2"), .linkedLibrary("usrsctp"),
  .linkedLibrary("ssl"), .linkedLibrary("crypto"), .linkedLibrary("c++"),
]

let rdp = Context.packageDirectory + "/vendor/freerdp"
let libraries: [Target] = [
  .target(
    name: "CRdp",
    cSettings: [.unsafeFlags(["-I" + rdp + "/include/freerdp3", "-I" + rdp + "/include/winpr3"])],
    linkerSettings: [
      .unsafeFlags(["-L" + rdp + "/lib", "-L" + rdp + "/lib/freerdp3"]),
      .linkedLibrary("freerdp-client3"), .linkedLibrary("freerdp3"), .linkedLibrary("winpr3"),
      .linkedLibrary("remdesk-common"), .linkedLibrary("rdpsnd-common"), .linkedLibrary("z"), .linkedFramework("Carbon"),
      // FreeRDP's pasteboard part for copied files (client_cliprdr_file_apple.m).
      .linkedFramework("AppKit"), .linkedFramework("UniformTypeIdentifiers"),
    ] + rtcLibrary
  ),
  .target(name: "StreamProtocol"),
  .systemLibrary(name: "CDataChannel"),
  .target(
    name: "StreamTransport",
    dependencies: ["CDataChannel", "StreamProtocol"],
    swiftSettings: rtcHeaders,
    linkerSettings: rtcLibrary
  ),
  .target(name: "StreamGateway"),
  .target(name: "StreamHelper", dependencies: ["StreamGateway", "StreamPublisher", "StreamProtocol", "StreamViewer", "StreamLink"]),
  .target(name: "StreamViewer", dependencies: ["StreamProtocol", "StreamPublisher", "CPublisherPeer"]),
  .target(name: "StreamLink"),
  // AppKit glue driven from the main thread and a link queue; strict concurrency adds annotations only.
  .target(name: "StreamViewerApp", dependencies: ["CRdp", "StreamLink", "StreamProtocol", "StreamPublisher"],
          swiftSettings: [.swiftLanguageMode(.v5)],
          linkerSettings: ["CoreMedia", "VideoToolbox", "AVFoundation", "AppKit"].map { .linkedFramework($0) }),
  // The publisher's PeerConnection on libdatachannel's C++ API: the C API has no pacing handler and
  // cannot keep one RTP config per codec on a track.
  .target(
    name: "CPublisherPeer",
    cxxSettings: [.unsafeFlags(["-I" + vendor + "/include"])],
    linkerSettings: [.linkedLibrary("datachannel")] + rtcLibrary
  ),
  .target(
    name: "StreamPublisher",
    dependencies: [
      "CPublisherPeer", "StreamProtocol", .product(name: "MacMediaFacade", package: "mac-media"),
    ]
  ),
]

let executables: [Target] = [
  .executableTarget(name: "LobeHubRemote", dependencies: ["StreamViewerApp"], swiftSettings: [.swiftLanguageMode(.v5)]),
  .executableTarget(name: "LobeHubStreamHelper", dependencies: ["StreamHelper"]),
  // Windows the multi-window tests capture, so they never stream the person's own windows.
  .executableTarget(name: "LobeHubTestWindows", swiftSettings: [.swiftLanguageMode(.v5)]),
  .executableTarget(
    name: "LobeHubStreamLoopback",
    dependencies: ["StreamPublisher", "StreamProtocol", "StreamViewer", "StreamHelper", "StreamLink", "StreamGateway"],
    // A test tool driven from one stdin thread and one frame timer; strict concurrency adds nothing.
    swiftSettings: [.swiftLanguageMode(.v5)],
    linkerSettings: ["CoreMedia", "CoreVideo", "VideoToolbox"].map { .linkedFramework($0) }
  ),
]

let tests: [Target] = [
  .testTarget(name: "StreamProtocolTests", dependencies: ["StreamProtocol"]),
  .testTarget(name: "StreamGatewayTests", dependencies: ["StreamGateway"]),
  .testTarget(name: "StreamHelperTests", dependencies: ["StreamHelper", "StreamLink", "StreamGateway", "StreamPublisher", "StreamProtocol", "LobeHubTestWindows"]),
  .testTarget(name: "StreamPublisherTests", dependencies: ["StreamPublisher", "LobeHubTestWindows"]),
  .testTarget(name: "StreamViewerTests", dependencies: ["StreamViewer", "StreamPublisher", "StreamProtocol"]),
  .testTarget(name: "StreamLinkTests", dependencies: ["StreamLink"]),
  .testTarget(name: "StreamViewerAppTests", dependencies: ["StreamViewerApp", "StreamLink", "StreamPublisher"]),
  .testTarget(
    name: "StreamTransportTests",
    dependencies: ["StreamTransport", "StreamProtocol"],
    swiftSettings: rtcHeaders
  ),
]

let package = Package(
  name: "LobeHubStream",
  platforms: [.macOS("14.2")],
  products: [
    .library(name: "StreamProtocol", targets: ["StreamProtocol"]),
    .library(name: "StreamTransport", targets: ["StreamTransport"]),
    .library(name: "StreamGateway", targets: ["StreamGateway"]),
    .library(name: "StreamHelper", targets: ["StreamHelper"]),
    .library(name: "StreamPublisher", targets: ["StreamPublisher"]),
    .executable(name: "LobeHubStreamHelper", targets: ["LobeHubStreamHelper"]),
    .executable(name: "LobeHubStreamLoopback", targets: ["LobeHubStreamLoopback"]),
  ],
  dependencies: [.package(path: "../../packages/mac-media")],
  targets: libraries + executables + tests,
  cxxLanguageStandard: .cxx17
)
