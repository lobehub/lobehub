import AppKit

/// "Add Computer": how another computer joins, as a sheet of the home window.
final class HomeAddComputerSheet: NSObject {
  static let downloadLink = "https://lobehub.com/download"
  private var panel: NSPanel?

  func present(over window: NSWindow) {
    let column = NSStackView()
    column.orientation = .vertical
    column.alignment = .leading
    column.spacing = 12
    column.edgeInsets = NSEdgeInsets(top: 24, left: 24, bottom: 20, right: 24)
    let icon = NSImageView(image: NSImage(systemSymbolName: "macbook.and.iphone", accessibilityDescription: nil)!)
    icon.symbolConfiguration = .init(pointSize: 28, weight: .regular)
    icon.contentTintColor = .controlAccentColor
    column.addArrangedSubview(icon)
    column.addArrangedSubview(HomeStyle.label(T("streaming.home.addComputer"), size: 15, weight: .semibold))
    let note = HomeStyle.label(T("streaming.home.addComputerNote"), color: .secondaryLabelColor, lines: 4)
    note.preferredMaxLayoutWidth = 292
    column.addArrangedSubview(note)
    let copy = HomeStyle.button(T("streaming.home.copyDownloadLink"), symbol: "link", target: self, action: #selector(copyLink))
    let done = HomeStyle.button(T("streaming.home.done"), symbol: nil, primary: true, target: self, action: #selector(close))
    let buttons = NSStackView(views: [NSView(), copy, done])
    buttons.spacing = 8
    column.addArrangedSubview(buttons)
    column.setCustomSpacing(20, after: note)
    column.translatesAutoresizingMaskIntoConstraints = false
    buttons.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -48).isActive = true
    column.widthAnchor.constraint(equalToConstant: 340).isActive = true
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 340, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
    panel.contentView = column
    panel.setContentSize(column.fittingSize)
    self.panel = panel
    window.beginSheet(panel) { _ in withExtendedLifetime(self) {} }
  }

  @objc private func copyLink() {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(Self.downloadLink, forType: .string)
  }

  @objc private func close() {
    guard let panel, let parent = panel.sheetParent else { return }
    parent.endSheet(panel)
  }
}
