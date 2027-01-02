import Foundation
import Testing
@testable import StreamViewerApp

struct RdpFrameRateAskTests {
  final class Clock {
    var later: [() -> Void] = []
    func after(_: TimeInterval, _ work: @escaping () -> Void) { later.append(work) }
    func fire() { let work = later; later = []; work.forEach { $0() } }
  }

  @Test func startsAtOnceWithAPcThatCannotSetIt() {
    let ask = RdpFrameRateAsk()
    var sent: [Int] = [], started = 0
    ask.ask(fps: 60, send: { sent.append($0) }, after: Clock().after) { started += 1 }
    #expect(sent.isEmpty)
    #expect(started == 1)
  }

  @Test func startsOnceThePcHasAnswered() {
    let ask = RdpFrameRateAsk()
    ask.supported = true
    let clock = Clock()
    var sent: [Int] = [], started = 0
    ask.ask(fps: 60, send: { sent.append($0) }, after: clock.after) { started += 1 }
    #expect(sent == [60])
    #expect(started == 0, "Windows reads the value as the connection starts")
    ask.answered()
    #expect(started == 1)
    clock.fire()
    ask.answered()
    #expect(started == 1, "once")
  }

  @Test func startsAnywayWhenNoAnswerComes() {
    let ask = RdpFrameRateAsk()
    ask.supported = true
    let clock = Clock()
    var started = 0
    ask.ask(fps: 30, send: { _ in }, after: clock.after) { started += 1 }
    clock.fire()
    #expect(started == 1)
    ask.answered()
    #expect(started == 1)
  }

  @Test func keepsTheChoicePerPcTickedUntilUnticked() {
    let defaults = UserDefaults(suiteName: "rdp-fps-\(UUID())")!
    let pc = RdpFrameRatePreference(defaults: defaults, deviceId: "pc-1")
    #expect(pc.read())
    pc.write(false)
    #expect(!pc.read())
    #expect(RdpFrameRatePreference(defaults: defaults, deviceId: "pc-2").read(), "kept per PC")
  }
}
