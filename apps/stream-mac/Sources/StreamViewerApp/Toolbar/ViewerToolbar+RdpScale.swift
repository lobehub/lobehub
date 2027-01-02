import AppKit

extension ViewerToolbar {
  /// Remote Desktop's scale: Sharp (every pixel of this screen, text at its usual size) or Fast
  /// (a pixel per point, less to send), the one in use checked.
  func rdpScaleMenu() -> NSMenu {
    let menu = NSMenu()
    menu.addItem(NSMenuItem.sectionHeader(title: T("streaming.rdp.scale")))
    for (scale, label, hint) in [(RdpScale.sharp, "streaming.rdp.scaleSharp", "streaming.rdp.scaleSharpHint"),
                                 (.fast, "streaming.rdp.scaleFast", "streaming.rdp.scaleFastHint")] {
      let item = ClosureMenuItem(title: T(label)) { [weak self] in self?.onRdpScale?(scale) }
      if #available(macOS 14.4, *) { item.subtitle = T(hint) }
      item.state = (scale == .sharp) == state.rdpSharp ? .on : .off
      menu.addItem(item)
    }
    return menu
  }
}
