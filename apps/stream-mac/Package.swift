// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "LobeHubStream",
  platforms: [.macOS("14.2")],
  products: [
    .library(name: "StreamProtocol", targets: ["StreamProtocol"]),
  ],
  targets: [
    .target(name: "StreamProtocol"),
    .testTarget(name: "StreamProtocolTests", dependencies: ["StreamProtocol"]),
  ]
)
