import AppKit

// Test windows for the multi-window streaming tests: opens --count windows (default 2) titled
// "Test Window 1"…, each repainting a moving bar 30 times a second so a capture always has frames,
// then prints {"windows":[{"id":<CGWindowID>,"title":…,"pid":…}]} on stdout. Lines on stdin:
// "close <id>" closes one; EOF quits.

final class Painter: NSView {
  var tick = 0
  let hue: CGFloat
  init(frame: NSRect, hue: CGFloat) { self.hue = hue; super.init(frame: frame) }
  required init?(coder: NSCoder) { fatalError() }
  override func draw(_ dirtyRect: NSRect) {
    NSColor(calibratedHue: hue, saturation: 0.6, brightness: 0.9, alpha: 1).setFill()
    bounds.fill()
    NSColor.black.setFill()
    let x = CGFloat(tick % 100) / 100 * bounds.width
    NSRect(x: x, y: 0, width: 40, height: bounds.height).fill()
  }
}

let count = CommandLine.arguments.firstIndex(of: "--count").flatMap { Int(CommandLine.arguments[$0 + 1]) } ?? 2
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
var windows: [NSWindow] = []
var painters: [Painter] = []
for index in 0..<count {
  let window = NSWindow(contentRect: NSRect(x: 80 + index * 60, y: 120 + index * 60, width: 480, height: 300),
                        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
  window.title = "Test Window \(index + 1)"
  let painter = Painter(frame: window.contentLayoutRect, hue: CGFloat(index) / CGFloat(max(count, 1)))
  window.contentView = painter
  window.isReleasedWhenClosed = false
  window.orderFrontRegardless()
  windows.append(window)
  painters.append(painter)
}
Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { _ in
  for painter in painters { painter.tick += 1; painter.needsDisplay = true }
}
DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
  let list = windows.map { ["id": $0.windowNumber, "title": $0.title, "pid": Int(getpid())] as [String: Any] }
  if let data = try? JSONSerialization.data(withJSONObject: ["windows": list]) {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
  }
}
Thread.detachNewThread {
  while let line = readLine() {
    let parts = line.split(separator: " ")
    if parts.first == "close", parts.count == 2, let id = Int(parts[1]) {
      DispatchQueue.main.async { windows.first { $0.windowNumber == id }?.close() }
    }
  }
  exit(0)
}
app.run()
