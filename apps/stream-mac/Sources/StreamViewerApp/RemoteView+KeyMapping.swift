import StreamProtocol

/// Keys on their way out go through the KeyMapper: as they are to a Mac, ⌘ as Ctrl (or the Windows
/// key) to a PC. ⌘Tab and ⌘Space reach the view through the helper's system-key tap, so they are
/// mapped here like any other shortcut.
extension RemoteView {
  /// The route follows the publisher's platform, the mode the person's choice; a key the old mapping
  /// holds down there is let go first.
  public func setKeyMapping(route: KeyRoute, mode: ModifierMode) {
    guard route != keyMapper.route || mode != keyMapper.mode else { return }
    for press in keyMapper.release() { emit(press) }
    keyMapper = KeyMapper(route: route, mode: mode)
  }

  func emitKey(_ code: String, _ phase: PressPhase) {
    for press in keyMapper.map(code, phase) { emit(press) }
  }

  /// The Caps Lock state every key event carries: a PC's lock follows this Mac's.
  func syncCapsLock(_ on: Bool) {
    for press in keyMapper.syncCapsLock(on) { emit(press) }
  }

  private func emit(_ press: KeyPress) { emit(.key(.init(code: press.code, phase: press.phase))) }
}
