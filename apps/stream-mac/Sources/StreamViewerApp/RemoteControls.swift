import AppKit
import StreamProtocol

/// The window's title bar controls: what is shown (the desktop or one window), the picture quality,
/// and the sound.
final class RemoteControls: NSObject, NSMenuDelegate {
  let accessory = NSTitlebarAccessoryViewController()
  var onSelect: ((StreamSource) -> Void)?
  var onListWindows: (() -> Void)?
  var onQuality: ((StreamQuality) -> Void)?
  var onSound: ((Bool) -> Void)?
  /// A window picked to become its own app here.
  var onPopOut: ((WindowEntry) -> Void)?

  private let source = NSPopUpButton(frame: .zero, pullsDown: false)
  private let quality = NSPopUpButton(frame: .zero, pullsDown: false)
  private let sound = NSButton(checkboxWithTitle: String(localized: "Sound"), target: nil, action: nil)
  private let popOut = NSPopUpButton(frame: .zero, pullsDown: true)
  private var windows: [WindowEntry] = []
  private var selected: StreamSource = .display

  static let qualities: [(String, StreamQuality)] = [
    (String(localized: "Automatic"), StreamQuality()),
    (String(localized: "Sharp (Retina)"), StreamQuality(scale: 2)),
    (String(localized: "Fast (720p)"), StreamQuality(maxShortSide: 720, scale: 1)),
  ]

  override init() {
    super.init()
    source.controlSize = .small
    source.menu?.delegate = self
    source.target = self
    source.action = #selector(sourcePicked)
    quality.controlSize = .small
    quality.addItems(withTitles: Self.qualities.map(\.0))
    quality.target = self
    quality.action = #selector(qualityPicked)
    sound.controlSize = .small
    sound.state = .on
    sound.target = self
    sound.action = #selector(soundToggled)
    popOut.controlSize = .small
    popOut.menu?.delegate = self
    popOut.target = self
    popOut.action = #selector(popOutPicked)
    let stack = NSStackView(views: [source, popOut, quality, sound])
    stack.spacing = 8
    stack.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 10)
    stack.frame = NSRect(x: 0, y: 0, width: 400, height: 28)
    accessory.view = stack
    accessory.layoutAttribute = .trailing
    rebuildSources()
  }

  func show(windows next: [WindowEntry]) {
    windows = next
    rebuildSources()
  }

  func show(selected next: StreamSource) {
    selected = next
    rebuildSources()
  }

  func menuWillOpen(_ menu: NSMenu) { onListWindows?() }

  private func rebuildSources() {
    source.removeAllItems()
    source.addItem(withTitle: String(localized: "Desktop"))
    source.lastItem?.representedObject = 0
    if !windows.isEmpty { source.menu?.addItem(.separator()) }
    for window in windows {
      let title = window.title.isEmpty ? window.app : "\(window.app) — \(window.title)"
      source.addItem(withTitle: String(title.prefix(80)))
      source.lastItem?.representedObject = window.id
    }
    popOut.removeAllItems()
    popOut.addItem(withTitle: String(localized: "Pop Out"))
    for window in windows where window.bundleId != nil {
      let title = window.title.isEmpty ? window.app : "\(window.app) — \(window.title)"
      popOut.addItem(withTitle: String(title.prefix(80)))
      popOut.lastItem?.representedObject = window.id
    }
    switch selected {
    case let .window(windowId):
      if let item = source.itemArray.first(where: { ($0.representedObject as? Int) == windowId }) { source.select(item) }
    default: source.selectItem(at: 0)
    }
  }

  @objc private func sourcePicked() {
    guard let id = source.selectedItem?.representedObject as? Int else { return }
    onSelect?(id == 0 ? .display : .window(windowId: id))
  }

  @objc private func popOutPicked() {
    guard let id = popOut.selectedItem?.representedObject as? Int, let window = windows.first(where: { $0.id == id }) else { return }
    onPopOut?(window)
  }

  @objc private func qualityPicked() { onQuality?(Self.qualities[max(0, quality.indexOfSelectedItem)].1) }

  @objc private func soundToggled() { onSound?(sound.state == .on) }
}
