import StreamProtocol
import Testing
@testable import StreamPublisher

private typealias Item = ControlMessage.MenuItem

private final class Fake: @unchecked Sendable {
  var menus: [String: [Item]] = ["com.apple.TextEdit": [Item(title: "File", enabled: true, items: [Item(title: "Save…", enabled: false)])]]
  var front = "com.apple.TextEdit"
  var reads = 0
  var sent: [ControlMessage.AppMenu] = []
}

private func watch(_ fake: Fake) -> MenuWatch {
  MenuWatch(read: { fake.reads += 1; return fake.menus[$0] }, isFront: { fake.front == $0 }, send: { fake.sent.append($0) },
            run: { $0() }, deliver: { $0() })
}

@Test func askingSendsTheMenusAtOnceEvenWhenNothingChanged() {
  let fake = Fake()
  let menus = watch(fake)
  menus.ask("com.apple.TextEdit")
  menus.ask("com.apple.TextEdit")
  #expect(fake.sent.count == 2 && fake.sent[0].menus == fake.menus["com.apple.TextEdit"])
}

@Test func aLookSendsTheMenusOnlyWhenTheyChanged() {
  let fake = Fake()
  let menus = watch(fake)
  menus.ask("com.apple.TextEdit")
  menus.look()
  #expect(fake.sent.count == 1)
  fake.menus["com.apple.TextEdit"]?[0].items?[0].enabled = true // a document was edited there
  menus.look()
  #expect(fake.sent.count == 2 && fake.sent[1].menus[0].items?[0].enabled == true)
}

@Test func anAppNotInFrontIsNotReadAgain() {
  let fake = Fake()
  let menus = watch(fake)
  menus.ask("com.apple.TextEdit")
  fake.front = "com.apple.Safari"
  menus.look()
  #expect(fake.reads == 1)
  menus.stop()
  fake.front = "com.apple.TextEdit"
  menus.look()
  #expect(fake.reads == 1) // stopped: no longer watched
}
