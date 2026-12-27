// swift-tools-version: 6.0
import PackageDescription

/// libdatachannel is built into vendor/ by scripts/build-libdatachannel.sh (pinned to the version the
/// legacy Electron path uses).
let vendor = Context.packageDirectory + "/vendor/libdatachannel"

let package = Package(
  name: "LobeHubStream",
  platforms: [.macOS("14.2")],
  products: [
    .library(name: "StreamProtocol", targets: ["StreamProtocol"]),
    .library(name: "StreamTransport", targets: ["StreamTransport"]),
    .library(name: "StreamGateway", targets: ["StreamGateway"]),
    .library(name: "StreamHelper", targets: ["StreamHelper"]),
    .executable(name: "LobeHubStreamHelper", targets: ["LobeHubStreamHelper"]),
    .library(name: "StreamPublisher", targets: ["StreamPublisher"]),
    .executable(name: "LobeHubStreamLoopback", targets: ["LobeHubStreamLoopback"]),
  ],
  targets: [
    .target(name: "StreamProtocol"),
    .systemLibrary(name: "CDataChannel"),
    .target(
      name: "StreamTransport",
      dependencies: ["CDataChannel", "StreamProtocol"],
      swiftSettings: [.unsafeFlags(["-Xcc", "-I" + vendor + "/include"])],
      linkerSettings: [
        .unsafeFlags(["-L" + vendor + "/lib", "-Xlinker", "-rpath", "-Xlinker", vendor + "/lib"]),
      ]
    ),
    .target(name: "StreamGateway"),
    .target(name: "StreamHelper", dependencies: ["StreamGateway"]),
    .executableTarget(name: "LobeHubStreamHelper", dependencies: ["StreamHelper"]),
    // The publisher's PeerConnection on libdatachannel's C++ API: the C API has no pacing handler and
    // cannot keep one RTP config per codec on a track.
    .target(
      name: "CPublisherPeer",
      cxxSettings: [.unsafeFlags(["-I" + vendor + "/include"])],
      linkerSettings: [
        .linkedLibrary("datachannel"),
        .unsafeFlags(["-L" + vendor + "/lib", "-Xlinker", "-rpath", "-Xlinker", vendor + "/lib"]),
      ]
    ),
    .target(name: "StreamPublisher", dependencies: ["CPublisherPeer", "StreamProtocol"]),
    .executableTarget(
      name: "LobeHubStreamLoopback",
      dependencies: ["StreamPublisher", "StreamProtocol"],
      // A test tool driven from one stdin thread and one frame timer; strict concurrency adds nothing.
      swiftSettings: [.swiftLanguageMode(.v5)],
      linkerSettings: ["CoreMedia", "CoreVideo", "VideoToolbox"].map { .linkedFramework($0) }
    ),
    .testTarget(name: "StreamProtocolTests", dependencies: ["StreamProtocol"]),
    .testTarget(name: "StreamGatewayTests", dependencies: ["StreamGateway"]),
    .testTarget(name: "StreamHelperTests", dependencies: ["StreamHelper"]),
    .testTarget(name: "StreamPublisherTests", dependencies: ["StreamPublisher"]),
    .testTarget(
      name: "StreamTransportTests",
      dependencies: ["StreamTransport", "StreamProtocol"],
      swiftSettings: [.unsafeFlags(["-Xcc", "-I" + vendor + "/include"])]
    ),
  ],
  cxxLanguageStandard: .cxx17
)
