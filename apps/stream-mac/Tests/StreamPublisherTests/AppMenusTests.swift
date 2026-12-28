import Testing
@testable import StreamPublisher

// kAXMenuItemModifier*: 0 ⌘, 1 shift, 2 option, 4 control, 8 no ⌘.
@Test func aMenuItemsShortcutComesOutAsAKeyAndItsModifiers() throws {
  let save = try #require(AppMenus.shortcut(char: "S", flags: 0))
  #expect(save.key == "s" && save.modifiers == [.command])
  let saveAs = try #require(AppMenus.shortcut(char: "S", flags: 1 | 2))
  #expect(saveAs.modifiers == [.command, .shift, .option])
  let noCommand = try #require(AppMenus.shortcut(char: "F", flags: 8 | 4))
  #expect(noCommand.modifiers == [.control])
}

@Test func aShortcutWithoutACharacterHasNone() {
  #expect(AppMenus.shortcut(char: nil, flags: 0) == nil)
  #expect(AppMenus.shortcut(char: "", flags: 0) == nil)
  // A function key's private-use character is not a key equivalent the viewer can show.
  #expect(AppMenus.shortcut(char: "\u{F704}", flags: 0) == nil)
  // Enter Full Screen: fn F, a modifier AX reports past the four.
  #expect(AppMenus.shortcut(char: "F", flags: 24) == nil)
}
