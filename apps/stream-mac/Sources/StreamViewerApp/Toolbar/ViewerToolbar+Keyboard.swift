import AppKit

extension ViewerToolbar {
  /// Between a Mac and a PC: what ⌘ sends there (Ctrl or the Windows key), the choice checked.
  func keyboardMenu() -> NSMenu {
    let menu = NSMenu()
    guard let choices = state.keyRoute.modifierChoices else { return menu }
    menu.addItem(NSMenuItem.sectionHeader(title: T(choices.heading)))
    for choice in choices.choices {
      let item = ClosureMenuItem(title: T(choice.label)) { [weak self] in self?.onModifierMode?(choice.mode) }
      item.state = choice.mode == state.modifierMode ? .on : .off
      menu.addItem(item)
    }
    return menu
  }
}
