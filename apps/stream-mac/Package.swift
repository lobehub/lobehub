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
    .testTarget(name: "StreamProtocolTests", dependencies: ["StreamProtocol"]),
    .testTarget(
      name: "StreamTransportTests",
      dependencies: ["StreamTransport", "StreamProtocol"],
      swiftSettings: [.unsafeFlags(["-Xcc", "-I" + vendor + "/include"])]
    ),
  ]
)
