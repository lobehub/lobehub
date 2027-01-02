import Darwin
import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

// The same bytes and answers as sources/android/__tests__ (scrcpyProtocol, adb, keycodes).

private func u32(_ v: UInt32) -> Data { var d = Data(); d.appendU32(v); return d }
private func frameHeader(_ flags: UInt64, _ size: Int) -> Data { var d = Data(); d.appendU64(flags); d.appendU32(UInt32(size)); return d }
private func sessionHeader(_ w: UInt32, _ h: UInt32) -> Data { var d = Data(); d.appendU32(0x8000_0000); d.appendU32(w); d.appendU32(h); return d }
private let config = Data([0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68, 3])
private let frame = Data([0, 0, 0, 1, 0x65, 9, 9, 9])
private let stream = u32(0x6832_3634) + sessionHeader(1080, 2400) + frameHeader(1 << 62, config.count) + config
  + frameHeader((1 << 61) | 33_333, frame.count) + frame

@Test func theDemuxerReadsTheCodecTheSizeConfigPacketsAndKeyframes() throws {
  let events = try Scrcpy.Demuxer(dummyByte: true).push(Data([0]) + stream)
  #expect(events == [
    .codec(.h264), .session(width: 1080, height: 2400),
    .packet(config: true, key: false, pts: nil, data: config),
    .packet(config: false, key: true, pts: 33_333, data: frame),
  ])
  // The same messages when the bytes arrive one at a time.
  let demuxer = Scrcpy.Demuxer(dummyByte: false)
  var one: [Scrcpy.Event] = []
  for byte in stream { one += try demuxer.push(Data([byte])) }
  #expect(one == Array(events))
}

@Test func aDisabledStreamAndCorruptBytesAreReported() throws {
  #expect(try Scrcpy.Demuxer(dummyByte: false).push(u32(1)) == [.disabled(error: true)])
  #expect(throws: Scrcpy.Corrupt.self) { try Scrcpy.Demuxer(dummyByte: false).push(u32(0x0061_7631)) }
  #expect(throws: Scrcpy.Corrupt.self) { try Scrcpy.Demuxer(dummyByte: false).push(u32(0x6832_3634) + frameHeader(0, 0)) }
}

@Test func annexBSplitsOnBothStartCodesAndBecomesAvcc() {
  let nals = Scrcpy.splitAnnexB(Data([0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x68, 2, 3]))
  #expect(nals == [Data([0x67, 1]), Data([0x68, 2, 3])])
  #expect(Scrcpy.avcc(nals) == Data([0, 0, 0, 2, 0x67, 1, 0, 0, 0, 3, 0x68, 2, 3]))
  #expect(Scrcpy.isParameterSet(.h264, Data([0x67])) && Scrcpy.isParameterSet(.h264, Data([0x68])))
  #expect(!Scrcpy.isParameterSet(.h264, Data([0x65])))
  #expect(Scrcpy.isParameterSet(.h265, Data([0x40, 1])) && !Scrcpy.isParameterSet(.h265, Data([0x26, 1])))
}

@Test func controlMessagesHaveScrcpysLayouts() {
  let position = Scrcpy.Position(width: 1080, height: 2400, x: 540, y: 1200)
  let touch = Scrcpy.touch(.down, pointer: Scrcpy.genericFinger, at: position, pressure: 1)
  #expect(touch.count == 32 && touch[0] == 2 && touch[1] == 0)
  #expect(Int64(bitPattern: touch.u64(2)) == -2)
  #expect(touch.u32(10) == 540 && touch.u32(14) == 1200)
  #expect(touch[18...19] == Data([0x04, 0x38]) && touch[20...21] == Data([0x09, 0x60]) && touch[22...23] == Data([0xff, 0xff]))
  #expect(touch.u32(24) == 0 && touch.u32(28) == 0)
  #expect(Scrcpy.keycode(.up, 4, meta: 1) == Data([0, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 1]))
  let scroll = Scrcpy.scroll(at: position, horizontal: 0, vertical: -1)
  #expect(scroll.count == 21 && scroll[13...14] == Data([0, 0]) && scroll[15...16] == Data([0xf8, 0x00])) // -1/16 of full scale
  let clipboard = Scrcpy.setClipboard(sequence: 7, text: "你好", paste: true)
  #expect(clipboard[0] == 9 && clipboard.u64(1) == 7 && clipboard[9] == 1 && clipboard.u32(10) == 6)
  #expect(String(decoding: clipboard.dropFirst(14), as: UTF8.self) == "你好")
  #expect(Scrcpy.resetVideo == Data([17]))
  let args = Scrcpy.serverArguments(bitRate: 8_000_000, codec: .h264, maxFps: 60, maxSize: 1920, scid: "0abc1234")
  #expect(args.first == "5.1")
  for expected in ["scid=0abc1234", "tunnel_forward=true", "audio=false", "video_codec=h264", "video_bit_rate=8000000", "max_size=1920"] {
    #expect(args.contains(expected))
  }
}

@Test func adbListsPhonesUsableFirstAndIgnoresDaemonLines() {
  let output = ["List of devices attached", "R5CT1234      unauthorized usb:1-1 transport_id:3",
                "1A2B3C4D      device usb:1-2 product:husky model:Pixel_8_Pro device:husky transport_id:1",
                "192.168.1.5:5555 offline transport_id:2", "emulator-5554 recovery transport_id:4", ""].joined(separator: "\n")
  #expect(Adb.parseDevices(output) == [
    AndroidEntry(model: "Pixel 8 Pro", serial: "1A2B3C4D", state: .device),
    AndroidEntry(model: "192.168.1.5:5555", serial: "192.168.1.5:5555", state: .offline),
    AndroidEntry(model: "R5CT1234", serial: "R5CT1234", state: .unauthorized),
  ])
  #expect(Adb.parseDevices("* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n").isEmpty)
  #expect(Adb.candidates(environment: ["ADB": "/custom/adb", "ANDROID_HOME": "/sdk", "PATH": "/opt/homebrew/bin:/usr/bin"], home: "/Users/me") == [
    "/custom/adb", "/sdk/platform-tools/adb", "/Users/me/Library/Android/sdk/platform-tools/adb", "/opt/homebrew/bin/adb",
    "/usr/local/bin/adb", "/usr/bin/adb",
  ])
}

@Test func keysCarryTheModifiersHeldAndFingersJoinAGesture() {
  #expect(AndroidKeycodes.key("KeyA") == 29 && AndroidKeycodes.key("KeyZ") == 54 && AndroidKeycodes.key("Digit0") == 7)
  #expect(AndroidKeycodes.key("Backspace") == 67 && AndroidKeycodes.key("F13") == nil)
  var control = AndroidControl()
  _ = control.messages(for: .key(.init(code: "ShiftLeft", phase: .down)), width: 1080, height: 2400)
  let a = control.messages(for: .key(.init(code: "KeyA", phase: .down)), width: 1080, height: 2400)
  #expect(a == [Scrcpy.keycode(.down, 29, meta: 0x41)])
  // One finger down, then a second joins: only the new one goes down.
  #expect(control.messages(for: .touch(.init(phase: .down, points: [.init(x: 0.5, y: 0.5)])), width: 1080, height: 2400).count == 1)
  let second = control.messages(for: .touch(.init(phase: .down, points: [.init(x: 0.5, y: 0.5), .init(x: 0.6, y: 0.6)])), width: 1080, height: 2400)
  #expect(second == [Scrcpy.touch(.down, pointer: Scrcpy.virtualFinger, at: .init(width: 1080, height: 2400, x: 648, y: 1440), pressure: 1)])
  #expect(control.messages(for: .touch(.init(phase: .up, points: [.init(x: 0.5, y: 0.5), .init(x: 0.6, y: 0.6)])), width: 1080, height: 2400).count == 2)
  // Siri has no Android meaning; Back has.
  #expect(control.messages(for: .button(.init(name: .siri, phase: .down)), width: 1080, height: 2400).isEmpty)
  #expect(control.messages(for: .button(.init(name: .back, phase: .down)), width: 1080, height: 2400) == [Scrcpy.keycode(.down, 4)])
  // Nothing before the picture has a size.
  #expect(control.messages(for: .touch(.init(phase: .down, points: [.init(x: 0.5, y: 0.5)])), width: 0, height: 0).isEmpty)
}

@Test func theServerJarIsOnlyEverOneWithThePinnedDigest() throws {
  let cache = FileManager.default.temporaryDirectory.appendingPathComponent("lh-jar-\(UUID().uuidString.prefix(6))")
  defer { try? FileManager.default.removeItem(at: cache) }
  let good = Data("the jar".utf8)
  let digest = ScrcpyServer.digest(good)
  var asked: [String] = []
  // The first source serves tampered bytes, the second the real ones.
  let jar = try ScrcpyServer.ensure(bundled: nil, cache: cache, expected: digest, download: { url in
    asked.append(url.absoluteString)
    return url.absoluteString.contains("first") ? Data("tampered".utf8) : good
  }, urls: ["https://first.example/jar", "https://second.example/jar"])
  #expect(try Data(contentsOf: jar) == good)
  #expect(asked == ["https://first.example/jar", "https://second.example/jar"])
  // Cached now: no download.
  _ = try ScrcpyServer.ensure(bundled: nil, cache: cache, expected: digest, download: { _ in Issue.record("downloaded again"); return good })
  #expect(throws: ScrcpyServer.Unavailable.self) {
    try ScrcpyServer.ensure(bundled: nil, cache: cache.appendingPathComponent("empty"), expected: digest,
                            download: { _ in Data("tampered".utf8) }, urls: ["https://first.example/jar"])
  }
}

/// A phone on a loopback port: accepts the video socket (with its dummy byte) and the control one.
private final class FakePhone: @unchecked Sendable {
  let fd: Int32
  let port: UInt16
  var video: Int32 = -1, control: Int32 = -1

  init() {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, socklen_t(MemoryLayout<Int32>.size))
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    _ = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    listen(fd, 4)
    var bound = sockaddr_in()
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &bound) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) } }
    self.fd = fd
    port = UInt16(bigEndian: bound.sin_port)
  }

  func acceptBoth() {
    video = accept(fd, nil, nil)
    var dummy: UInt8 = 0
    _ = write(video, &dummy, 1)
    control = accept(fd, nil, nil)
  }

  func send(_ data: Data) { data.withUnsafeBytes { _ = write(video, $0.baseAddress, $0.count) } }

  func readControl(_ count: Int) -> Data {
    var out = Data()
    var buffer = [UInt8](repeating: 0, count: count)
    while out.count < count {
      let n = read(control, &buffer, count - out.count)
      if n <= 0 { break }
      out.append(contentsOf: buffer[0..<n])
    }
    return out
  }

  func close() { [video, control, fd].filter { $0 >= 0 }.forEach { Darwin.close($0) } }
}

@Test func aPhonesStreamBecomesFramesAndTouchesGoBackToIt() async throws {
  let phone = FakePhone()
  defer { phone.close() }
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lh-adb-\(UUID().uuidString.prefix(6))")
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  // adb as far as the stream uses it: push and forward answer, shell runs the "server" until killed.
  let adb = dir.appendingPathComponent("adb")
  try """
  #!/bin/sh
  case "$3" in
    forward) [ "$4" = "--remove" ] || echo \(phone.port) ;;
    shell) exec sleep 30 ;;
  esac
  exit 0
  """.write(to: adb, atomically: true, encoding: .utf8)
  chmod(adb.path, 0o755)
  let jar = dir.appendingPathComponent("server.jar")
  try Data("jar".utf8).write(to: jar)

  let accepted = Task.detached { phone.acceptBoth() }
  let frames = Locked<[AndroidStream.Frame]>([])
  let android = try AndroidStream(adb: adb.path, serial: "FAKE", serverJar: jar, bitRate: 4_000_000,
                                  onFrame: { frame in frames.withLock { $0.append(frame) } }, onStopped: { _ in })
  defer { android.close() }
  await accepted.value
  phone.send(stream)
  for _ in 0..<50 where frames.withLock({ $0.isEmpty }) { try await Task.sleep(for: .milliseconds(20)) }
  let first = try #require(frames.withLock { $0.first })
  #expect(first.key && first.width == 1080 && first.height == 2400)
  #expect(first.paramSets == [Data([0x67, 1, 2]), Data([0x68, 3])])
  #expect(first.data == Data([0, 0, 0, 4, 0x65, 9, 9, 9]))
  android.apply(.touch(.init(phase: .down, points: [.init(x: 0.5, y: 0.5)])))
  #expect(phone.readControl(32) == Scrcpy.touch(.down, pointer: Scrcpy.genericFinger, at: .init(width: 1080, height: 2400, x: 540, y: 1200), pressure: 1))
}
