import Testing
import StreamProtocol
@testable import StreamViewerApp

struct NetworkHintTests {
  private func reading(rtt: Double? = 40, late: Double? = nil, share: Double? = 1) -> SlowNetwork.Reading {
    .init(rttMs: rtt, sincePong: late, encoderShare: share)
  }

  @Test func theStreamIsSlowAfterFiveSlowSecondsInARowAndAFastOneStartsItAgain() {
    var slow = SlowNetwork()
    let feed = { (share: Double) in slow.feed(self.reading(share: share), for: .qualityAuto) }
    #expect((0..<4).map { _ in feed(0.1) } == [false, false, false, false])
    #expect(!feed(1))
    #expect((0..<4).map { _ in feed(0.1) } == [false, false, false, false])
    #expect(feed(0.1))
  }

  @Test func rdpIsSlowAtThreeSpikesWithinTenSecondsNotInARow() {
    var slow = SlowNetwork()
    let feed = { (rtt: Double) in slow.feed(self.reading(rtt: rtt), for: .rdpUdp) }
    // Loss: spikes between ordinary readings (1 % loss, measured).
    #expect([62, 185, 120, 175].map(feed) == [false, false, false, false])
    #expect(feed(167))
  }

  @Test func rdpSpikesFurtherApartThanTenSecondsAreNotSlow() {
    var slow = SlowNetwork()
    let feed = { (rtt: Double) in slow.feed(self.reading(rtt: rtt), for: .rdpUdp) }
    // A clean 30 ms link peaks below the line; two spikes, then eight ordinary seconds.
    #expect(([119, 160, 160] + Array(repeating: 62, count: 8)).map(feed).allSatisfy { !$0 })
    // Spikes after the first two left the window start a new count.
    #expect([160, 160].map(feed) == [false, false])
    #expect(feed(160))
  }

  @Test func rdpIsSlowByItsRoundTripOrALatePong() {
    #expect(!SlowNetwork.slow(reading(rtt: 149), for: .rdpUdp))
    #expect(SlowNetwork.slow(reading(rtt: 150), for: .rdpUdp))
    // No pong back for a while: it waits behind the same retransmits as the data.
    #expect(SlowNetwork.slow(reading(rtt: nil, late: 3), for: .rdpUdp))
    #expect(!SlowNetwork.slow(reading(rtt: nil, late: 2), for: .rdpUdp))
  }

  @Test func theStreamIsSlowWhenTheNetworkHoldsItsBitrateDownNotByDelayAlone() {
    #expect(SlowNetwork.slow(reading(share: 0.25), for: .qualityAuto))
    #expect(!SlowNetwork.slow(reading(share: 0.26), for: .qualityAuto))
    // A long delay alone stays smooth (measured): the round trip does not count for the stream.
    #expect(!SlowNetwork.slow(reading(rtt: 400, share: 1), for: .qualityAuto))
    #expect(!SlowNetwork.slow(reading(rtt: 40, share: nil), for: .qualityAuto))
    #expect(SlowNetwork.slow(reading(rtt: nil, late: 3, share: nil), for: .qualityAuto))
  }

  @Test func theRdpHintOnlyWhenUdpWouldBeNewAndThePcOpenedItsTrack() {
    #expect(NetworkHint.rdpUdpHelps(rdpUp: true, udpChosen: false, trackOpen: true))
    // Already tried: UDP is on, or it broke down this session and the track closed.
    #expect(!NetworkHint.rdpUdpHelps(rdpUp: true, udpChosen: true, trackOpen: true))
    #expect(!NetworkHint.rdpUdpHelps(rdpUp: true, udpChosen: false, trackOpen: false))
    #expect(!NetworkHint.rdpUdpHelps(rdpUp: false, udpChosen: false, trackOpen: true))
  }

  @Test func theQualityHintOnlyForSharpWhichTheAutomaticChoiceWouldNotSend() {
    var bar = ViewerToolbarState()
    bar.source = .display
    bar.connection = .connected
    bar.sources = .init(quality: true, scale: true)
    bar.quality = .init(maxBitrate: 50_000_000, maxShortSide: 1440, scale: nil)
    // Ceilings only: the picture is already lighter than automatic.
    #expect(!bar.sharpChosen)
    bar.quality.scale = 2
    #expect(bar.sharpChosen)
    bar.quality.scale = 1
    #expect(!bar.sharpChosen)
    bar.quality.scale = 2
    bar.sources = .init(quality: true, scale: false)
    #expect(!bar.sharpChosen)
  }

  @Test func eachHintAtMostOncePerWindowAndARunStartsOverInAnotherMode() {
    var watch = NetworkWatch()
    let slow = reading(rtt: 300, share: 0.1)
    let feed = { (hint: NetworkHint?, times: Int) in (0..<times).map { _ in watch.feed(slow, hint: hint) } }
    #expect(feed(.qualityAuto, 4) == [nil, nil, nil, nil])
    // Into RDP: the stream's slow seconds don't count for it.
    #expect(feed(.rdpUdp, 3) == [nil, nil, .rdpUdp])
    #expect(feed(.rdpUdp, 10).allSatisfy { $0 == nil })
    // Nothing to offer starts the run over.
    _ = feed(.qualityAuto, 4)
    #expect(feed(nil, 1) == [nil])
    #expect(feed(.qualityAuto, 4) == [nil, nil, nil, nil])
    #expect(feed(.qualityAuto, 1) == [.qualityAuto])
  }

  @Test func aTickWithoutFreshStatsCountsHowLongThePongIsLate() {
    var watch = NetworkWatch()
    let first = watch.take(now: 10)
    #expect(first == nil)
    watch.stats(rttMs: 80, encoderShare: 0.5, now: 10)
    let fresh = watch.take(now: 11)
    #expect(fresh == reading(rtt: 80, share: 0.5))
    let late = watch.take(now: 13.5)
    #expect(late == reading(rtt: nil, late: 3.5, share: nil))
  }
}
