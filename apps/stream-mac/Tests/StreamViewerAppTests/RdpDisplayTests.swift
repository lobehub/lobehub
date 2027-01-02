import Foundation
import Testing
@testable import StreamViewerApp

struct RdpDisplayTests {
  @Test func sharpGivesWindowsEveryPixelOfARetinaWindowAndScalesItsTextUp() {
    let layout = RdpDisplay.layout(points: CGSize(width: 1280, height: 800), backing: 2, scale: .sharp)
    #expect(layout == RdpLayout(width: 2560, height: 1600, desktopScale: 200, deviceScale: 180, pixelsPerPoint: 2))
  }

  @Test func fastGivesOnePixelPerPointAtNormalScale() {
    let layout = RdpDisplay.layout(points: CGSize(width: 1280, height: 800), backing: 2, scale: .fast)
    #expect(layout == RdpLayout(width: 1280, height: 800, desktopScale: 100, deviceScale: 100, pixelsPerPoint: 1))
  }

  @Test func aLayoutStaysWithinDisplayControlsLimitsWithAnEvenWidth() {
    let odd = RdpDisplay.layout(points: CGSize(width: 1001.7, height: 701.3), backing: 1, scale: .sharp)
    #expect(odd.width == 1000 && odd.height == 701)
    let tiny = RdpDisplay.layout(points: CGSize(width: 50, height: 20), backing: 2, scale: .sharp)
    #expect(tiny.width == 200 && tiny.height == 200)
    let huge = RdpDisplay.layout(points: CGSize(width: 6000, height: 5000), backing: 2, scale: .sharp)
    #expect(huge.width == 8192 && huge.height == 8192)
    // Within the area Windows said it takes in all, at the window's shape.
    let capped = RdpDisplay.layout(points: CGSize(width: 2000, height: 1000), backing: 2, scale: .sharp, area: 2_000_000)
    #expect(UInt64(capped.width) * UInt64(capped.height) <= 2_000_000)
    #expect(capped.width == 2000 && capped.height == 1000)
  }

  @Test func windowsScalesComeFromItsAllowedValues() {
    #expect(RdpDisplay.scales(1) == (100, 100))
    #expect(RdpDisplay.scales(1.5) == (150, 140))
    #expect(RdpDisplay.scales(2) == (200, 180))
    #expect(RdpDisplay.scales(3) == (300, 180))
    #expect(RdpDisplay.scales(9) == (500, 180))
  }

  @Test func theSessionStartsAtTheScreensSizeUntilTheWindowCanDriveIt() {
    let sharp = RdpDisplay.initial(screen: CGSize(width: 1512, height: 945), backing: 2, scale: .sharp)
    #expect(sharp.width == 3024 && sharp.height == 1888 && sharp.desktopScale == 200)
    let fast = RdpDisplay.initial(screen: CGSize(width: 1512, height: 945), backing: 2, scale: .fast)
    #expect(fast.width == 1512 && fast.height == 944 && fast.desktopScale == 100)
    // A 5K screen at most 3840 pixels wide: Windows scales by what it got.
    let large = RdpDisplay.initial(screen: CGSize(width: 2560, height: 1415), backing: 2, scale: .sharp)
    #expect(large.width == 3840 && large.desktopScale == 150 && large.deviceScale == 140)
  }

  @Test func theScaleIsKeptPerPCAndSharpUntilChosen() throws {
    let defaults = try #require(UserDefaults(suiteName: "lh-rdp-scale-\(UUID().uuidString)"))
    let pc = RdpScalePreference(defaults: defaults, deviceId: "pc")
    #expect(pc.read() == .sharp)
    pc.write(.fast)
    #expect(pc.read() == .fast)
    #expect(RdpScalePreference(defaults: defaults, deviceId: "pc").read() == .fast)
    #expect(RdpScalePreference(defaults: defaults, deviceId: "other").read() == .sharp)
    defaults.set("blurry", forKey: "lobehub.streaming.rdp-scale.pc")
    #expect(pc.read() == .sharp)
  }
}
