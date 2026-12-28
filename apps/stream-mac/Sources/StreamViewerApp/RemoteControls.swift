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
  /// A device's hardware button, pressed and let go.
  var onButton: ((InputMessage.DeviceButton.Name) -> Void)?
  /// A foldable opened (180) or closed (0).
  var onFold: ((Double) -> Void)?

  private let source = NSPopUpButton(frame: .zero, pullsDown: false)
  private let quality = NSPopUpButton(frame: .zero, pullsDown: false)
  private let sound = NSButton(checkboxWithTitle: String(localized: "Sound"), target: nil, action: nil)
  private let popOut = NSPopUpButton(frame: .zero, pullsDown: true)
  private var windows: [WindowEntry] = []
  private var simulators: [SimulatorEntry] = []
  private var phones: [AndroidEntry] = []
  private var selected: StreamSource = .display
  private let buttons = NSPopUpButton(frame: .zero, pullsDown: true)
  private let fold = NSButton(title: String(localized: "Unfold"), target: nil, action: nil)
  private var unfolded = false

  /// The buttons a device has: a phone has Back and Recent apps, a Simulator Siri-less Apple ones.
  static func buttons(for source: StreamSource) -> [(String, InputMessage.DeviceButton.Name)] {
    switch source {
    case .android:
      [(String(localized: "Back"), .back), (String(localized: "Home"), .home), (String(localized: "Recent apps"), .appSwitch),
       (String(localized: "Lock"), .lock), (String(localized: "Volume up"), .volumeUp), (String(localized: "Volume down"), .volumeDown)]
    case .simulator:
      [(String(localized: "Home"), .home), (String(localized: "Lock"), .lock), (String(localized: "Volume up"), .volumeUp),
       (String(localized: "Volume down"), .volumeDown)]
    default: []
    }
  }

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
    buttons.controlSize = .small
    buttons.target = self
    buttons.action = #selector(buttonPicked)
    buttons.isHidden = true
    fold.controlSize = .small
    fold.bezelStyle = .rounded
    fold.target = self
    fold.action = #selector(foldToggled)
    fold.isHidden = true
    let stack = NSStackView(views: [source, popOut, buttons, fold, quality, sound])
    stack.spacing = 8
    stack.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 10)
    stack.frame = NSRect(x: 0, y: 0, width: 400, height: 28)
    accessory.view = stack
    accessory.layoutAttribute = .trailing
    rebuildSources()
    fit()
  }

  func show(windows next: [WindowEntry]) {
    windows = next
    rebuildSources()
  }

  func show(selected next: StreamSource) {
    selected = next
    rebuildSources()
    let deviceButtons = Self.buttons(for: next)
    buttons.removeAllItems()
    buttons.addItem(withTitle: String(localized: "Device buttons"))
    for (title, name) in deviceButtons {
      buttons.addItem(withTitle: title)
      buttons.lastItem?.representedObject = name.rawValue
    }
    buttons.isHidden = deviceButtons.isEmpty
    // A device's picture is its own size: the quality choices are the desktop's.
    quality.isHidden = !deviceButtons.isEmpty
    popOut.isHidden = !deviceButtons.isEmpty
    if deviceButtons.isEmpty { fold.isHidden = true }
    fit()
  }

  func show(simulators nextSimulators: [SimulatorEntry], phones nextPhones: [AndroidEntry]) {
    simulators = nextSimulators
    phones = nextPhones
    rebuildSources()
  }

  /// A foldable is shown: offer to open or close it.
  func show(foldable: Bool, unfolded next: Bool) {
    unfolded = next
    fold.title = next ? String(localized: "Fold") : String(localized: "Unfold")
    fold.isHidden = !foldable
    fit()
  }

  /// How wide the controls are, all of each label shown.
  var width: CGFloat { accessory.view.frame.width }

  private func fit() {
    accessory.view.layoutSubtreeIfNeeded()
    accessory.view.setFrameSize(NSSize(width: accessory.view.fittingSize.width, height: 28))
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
    if !simulators.isEmpty || !phones.isEmpty { source.menu?.addItem(.separator()) }
    for simulator in simulators {
      source.addItem(withTitle: "\(simulator.name) (\(simulator.runtime))")
      source.lastItem?.representedObject = "simulator:" + simulator.udid
    }
    for phone in phones {
      source.addItem(withTitle: phone.model)
      source.lastItem?.representedObject = "android:" + phone.serial
      // Unauthorized or offline: listed, so the person knows to allow it on the phone.
      source.lastItem?.isEnabled = phone.state == .device
    }
    popOut.removeAllItems()
    popOut.addItem(withTitle: String(localized: "Pop Out"))
    for window in windows where window.bundleId != nil {
      let title = window.title.isEmpty ? window.app : "\(window.app) — \(window.title)"
      popOut.addItem(withTitle: String(title.prefix(80)))
      popOut.lastItem?.representedObject = window.id
    }
    let key: AnyHashable? = switch selected {
    case let .window(windowId): windowId
    case let .simulator(udid): "simulator:" + udid
    case let .android(serial): "android:" + serial
    case .display: nil
    }
    if let key, let item = source.itemArray.first(where: { ($0.representedObject as? AnyHashable) == key }) {
      source.select(item)
    } else {
      source.selectItem(at: 0)
    }
  }

  @objc private func sourcePicked() {
    if let key = source.selectedItem?.representedObject as? String {
      if key.hasPrefix("simulator:") { onSelect?(.simulator(udid: String(key.dropFirst(10)))) }
      if key.hasPrefix("android:") { onSelect?(.android(serial: String(key.dropFirst(8)))) }
      return
    }
    guard let id = source.selectedItem?.representedObject as? Int else { return }
    onSelect?(id == 0 ? .display : .window(windowId: id))
  }

  @objc private func buttonPicked() {
    guard let raw = buttons.selectedItem?.representedObject as? String, let name = InputMessage.DeviceButton.Name(rawValue: raw) else { return }
    onButton?(name)
  }

  @objc private func foldToggled() { onFold?(unfolded ? 0 : 180) }

  @objc private func popOutPicked() {
    guard let id = popOut.selectedItem?.representedObject as? Int, let window = windows.first(where: { $0.id == id }) else { return }
    onPopOut?(window)
  }

  @objc private func qualityPicked() { onQuality?(Self.qualities[max(0, quality.indexOfSelectedItem)].1) }

  @objc private func soundToggled() { onSound?(sound.state == .on) }
}
