// swift-tools-version:5.10
import PackageDescription

// The macOS media code LobeHub's streaming shares between the Electron addon
// (packages/electron-mac-stream, built by node-gyp from these same files) and the native Mac app
// (apps/stream-mac). Each folder is one capability; headers include each other by bare name.
let folders = ["capture", "clipboard", "encode", "input", "lock", "simulator"]

let package = Package(
  name: "MacMedia",
  platforms: [.macOS("14.2")],
  products: [
    .library(name: "MacMedia", targets: ["MacMedia"]),
    .library(name: "MacMediaFacade", targets: ["MacMediaFacade"]),
  ],
  targets: [
    .target(
      name: "MacMedia",
      publicHeadersPath: ".",
      cxxSettings: folders.map { .headerSearchPath($0) } + [.unsafeFlags(["-fobjc-arc"])],
      linkerSettings: [
        "AppKit", "ApplicationServices", "AudioToolbox", "CoreAudio", "CoreGraphics", "CoreMedia",
        "CoreVideo", "Foundation", "IOKit", "IOSurface", "ScreenCaptureKit", "VideoToolbox",
      ].map { .linkedFramework($0) }
    ),
    // Objective-C only in its public header, so Swift imports it without C++ interop.
    .target(
      name: "MacMediaFacade",
      dependencies: ["MacMedia"],
      cxxSettings: folders.map { .headerSearchPath("../MacMedia/" + $0) } + [.unsafeFlags(["-fobjc-arc"])]
    ),
  ],
  cxxLanguageStandard: .cxx17
)
