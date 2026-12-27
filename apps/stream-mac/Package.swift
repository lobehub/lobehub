// swift-tools-version: 6.0
import PackageDescription

/// libdatachannel is built into vendor/ by scripts/build-libdatachannel.sh (pinned to the version the
/// legacy Electron path uses).
let vendor = Context.packageDirectory + "/vendor/libdatachannel"

let rtcHeaders: [SwiftSetting] = [.unsafeFlags(["-Xcc", "-I" + vendor + "/include"])]
let rtcLibrary: [LinkerSetting] = [
  .unsafeFlags(["-L" + vendor + "/lib", "-Xlinker", "-rpath", "-Xlinker", vendor + "/lib"]),
]

let libraries: [Target] = [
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
  .executableTarget(name: "LobeHubStreamHelper", dependencies: ["StreamHelper"]),
  .executableTarget(
    name: "LobeHubStreamLoopback",
    dependencies: ["StreamPublisher", "StreamProtocol", "StreamViewer"],
    // A test tool driven from one stdin thread and one frame timer; strict concurrency adds nothing.
    swiftSettings: [.swiftLanguageMode(.v5)],
    linkerSettings: ["CoreMedia", "CoreVideo", "VideoToolbox"].map { .linkedFramework($0) }
  ),
]

let tests: [Target] = [
  .testTarget(name: "StreamProtocolTests", dependencies: ["StreamProtocol"]),
  .testTarget(name: "StreamGatewayTests", dependencies: ["StreamGateway"]),
  .testTarget(name: "StreamHelperTests", dependencies: ["StreamHelper", "StreamGateway", "StreamPublisher"]),
  .testTarget(name: "StreamPublisherTests", dependencies: ["StreamPublisher"]),
  .testTarget(name: "StreamViewerTests", dependencies: ["StreamViewer", "StreamPublisher", "StreamProtocol"]),
  .testTarget(name: "StreamLinkTests", dependencies: ["StreamLink"]),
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
