import Foundation
import Testing
@testable import StreamViewerApp

@Test func theTemplateOpensTheHomePage() {
  #expect(LaunchMode.resolve(arguments: ["Remote"], info: [:]) == .home)
  #expect(LaunchMode.resolve(arguments: ["Remote", "--home"], info: ["LHRemoteDeviceId": "pc"]) == .home)
}

@Test func aComputersViewerOpensItsDesktop() {
  #expect(LaunchMode.resolve(arguments: ["Remote"], info: ["LHRemoteDeviceId": "pc"]) == .desktop(deviceId: "pc"))
  #expect(LaunchMode.resolve(arguments: ["Remote", "--device", "mini"], info: [:]) == .desktop(deviceId: "mini"))
}

@Test func anAppsViewerOpensTheApp() {
  #expect(LaunchMode.resolve(arguments: ["Remote"], info: ["LHRemoteDeviceId": "pc", "LHRemoteBundleId": "calc"])
    == .app(deviceId: "pc", bundleId: "calc"))
  #expect(LaunchMode.resolve(arguments: ["Remote", "--device", "pc", "--bundle", "x"], info: [:]) == .app(deviceId: "pc", bundleId: "x"))
}
