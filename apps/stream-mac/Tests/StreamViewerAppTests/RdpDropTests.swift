import Foundation
import StreamProtocol
import Testing
@testable import StreamViewerApp

struct RdpDropTests {
  @Test func dropsAtThePixelThePointersOwnInputGoesTo() {
    let size = CGSize(width: 2560, height: 1440)
    #expect(RdpClient.pixel(0, 0, in: size) == .init(x: 0, y: 0))
    #expect(RdpClient.pixel(1, 1, in: size) == .init(x: 2559, y: 1439))
    #expect(RdpClient.pixel(0.5, 0.25, in: size) == .init(x: 1279, y: 359))
    // Clamped to the picture, as a press at its edge.
    #expect(RdpClient.pixel(-0.2, 1.4, in: size) == .init(x: 0, y: 1439))
    // No picture yet: nowhere to drop.
    #expect(RdpClient.pixel(0.5, 0.5, in: .zero) == nil)
  }

  @Test func answersAreMatchedToTheirDropOnce() {
    var drops = RdpDrops()
    let now = Date()
    let first = drops.start(["a.jpg"], computer: "Mac", at: now)
    let second = drops.start(["b.jpg", "c.jpg"], computer: "Mac", at: now)
    #expect(first != second)
    #expect(drops.finish(second)?.names == ["b.jpg", "c.jpg"])
    // Answered (or given up on) already: a late answer says nothing more.
    #expect(drops.finish(second) == nil)
    #expect(drops.finish(first)?.computer == "Mac")
    #expect(drops.finish(99) == nil)
  }

  @Test func holdsThePointerOnlyWhileWindowsDropsAndAtMostAFewSeconds() {
    var drops = RdpDrops()
    let now = Date()
    #expect(!drops.holdsPointer(at: now))
    let id = drops.start(["a.jpg"], computer: "Mac", at: now)
    #expect(drops.holdsPointer(at: now.addingTimeInterval(1)))
    // An older PC never answers: the pointer is the person's again soon all the same.
    #expect(!drops.holdsPointer(at: now.addingTimeInterval(RdpDrops.pointerHold + 0.1)))
    _ = drops.finish(id)
    #expect(!drops.holdsPointer(at: now.addingTimeInterval(1)))
  }

  @Test func onlyPointerInputIsHeld() {
    #expect(InputMessage.mouseMove(.init(x: 0, y: 0, s: 1)).movesPointer)
    #expect(!InputMessage.key(.init(code: "KeyA", phase: .down)).movesPointer)
  }

  @Test func saysWhereTheFilesWentOrWhereTheCopiesAre() {
    #expect(RdpDropNotice.text(names: ["a.jpg"], dropped: true, pc: "Studio PC", computer: "Mac")
      == .init(key: "streaming.rdp.dropped", values: ["name": "a.jpg", "pc": "Studio PC"]))
    #expect(RdpDropNotice.text(names: ["a.jpg", "b"], dropped: true, pc: "Studio PC", computer: "Mac")
      == .init(key: "streaming.rdp.droppedMany", values: ["count": "2", "pc": "Studio PC"]))
    #expect(RdpDropNotice.text(names: ["a.jpg"], dropped: false, pc: "Studio PC", computer: "Mac")
      == .init(key: "streaming.rdp.copied", values: ["name": "a.jpg", "computer": "Mac"]))
    #expect(RdpDropNotice.text(names: ["a.jpg", "b"], dropped: false, pc: "Studio PC", computer: "Mac")
      == .init(key: "streaming.rdp.copiedMany", values: ["count": "2", "computer": "Mac"]))
  }
}
