import AppKit

/// What the Remote Desktop sheets (sign-in, certificate) share: their width, padding and header.
enum RdpSheet {
  static let width: CGFloat = 340
  static let inset: CGFloat = 24
  static var content: CGFloat { width - inset * 2 }

  /// An SF Symbol, a title and one line of context, as each sheet opens.
  static func header(symbol: String, title text: String, note detail: String) -> [NSView] {
    let icon = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil) ?? NSImage())
    icon.symbolConfiguration = .init(pointSize: 26, weight: .regular)
    icon.contentTintColor = .secondaryLabelColor
    let title = NSTextField(labelWithString: text)
    title.font = .systemFont(ofSize: 15, weight: .semibold)
    title.lineBreakMode = .byTruncatingMiddle
    let note = NSTextField(wrappingLabelWithString: detail)
    note.font = .systemFont(ofSize: 12)
    note.textColor = .secondaryLabelColor
    note.preferredMaxLayoutWidth = content
    return [icon, title, note]
  }

  /// A sheet whose content is `view`, sized to it.
  static func window(for view: NSView) -> NSPanel {
    let sheet = NSPanel(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: true)
    sheet.contentView = view
    view.layoutSubtreeIfNeeded()
    sheet.setContentSize(view.fittingSize)
    return sheet
  }
}

/// A yes or no handed from the main thread to FreeRDP's, which waits for it: the first answer counts.
final class RdpAnswer: @unchecked Sendable {
  private let done = DispatchSemaphore(value: 0)
  private let lock = NSLock()
  private var value = false
  private var given = false

  func give(_ answer: Bool) {
    lock.lock()
    guard !given else { lock.unlock(); return }
    given = true
    value = answer
    lock.unlock()
    done.signal()
  }

  func wait() -> Bool {
    done.wait()
    lock.lock()
    defer { lock.unlock() }
    return value
  }
}
