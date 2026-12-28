import AppKit
import CoreGraphics
import Foundation

// --keys <app name> <action> [x y]: input for one app of this Mac, posted to that process only, so
// nothing lands in whatever else is in front (the E2E scripts run beside people's own windows).
//   activate          brings the app forward (its window becomes key)
//   chord             holds ⌥ and ⌘ for 0.7 s, then lets go
//   esc               presses Esc
//   click <window> <x> <y>  clicks that window of the app at that point (global, top-left origin);
//                     a click posted to a process gets no hit test, so it names its window
//   press <title>     presses that app's button of that title through accessibility (a click posted
//                     to a process does not reach AppKit's buttons)
//   tap <x> <y>       asks a native viewer to click there (global, top-left origin) through AppKit; it
//                     must have the LHRemoteTestInput default
//   nudge             a pointer move of no distance through the HID tap: "someone is at this Mac",
//                     with nothing typed and the pointer where it was
func runKeys(_ arguments: [String]) -> Never {
  guard arguments.count >= 2 else {
    FileHandle.standardError.write(Data("--keys <app name> activate|chord|esc|press title|click window x y|nudge\n".utf8))
    exit(2)
  }
  let name = arguments[0], action = arguments[1]
  if action == "nudge" {
    // A keyboard event retyped as flagsChanged loses its key code at the HID tap and types an A.
    let here = CGEvent(source: nil)?.location ?? .zero
    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: here, mouseButton: .left)?.post(tap: .cghidEventTap)
    exit(0)
  }
  guard let app = NSWorkspace.shared.runningApplications.first(where: { $0.localizedName == name }) else {
    FileHandle.standardError.write(Data("no app named \(name)\n".utf8))
    exit(1)
  }
  let pid = app.processIdentifier
  func flags(_ code: CGKeyCode, _ mask: CGEventFlags) {
    let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true)!
    event.type = .flagsChanged
    event.flags = mask
    event.postToPid(pid)
  }
  switch action {
  case "activate":
    app.activate()
  case "chord":
    flags(58, .maskAlternate)
    usleep(40_000)
    flags(55, [.maskAlternate, .maskCommand])
    usleep(700_000)
    flags(55, .maskAlternate)
    usleep(40_000)
    flags(58, [])
  case "esc":
    for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: down)!.postToPid(pid) }
  case "press":
    guard arguments.count >= 3 else { exit(2) }
    func find(_ element: AXUIElement, depth: Int) -> AXUIElement? {
      var role: CFTypeRef?, title: CFTypeRef?
      AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role)
      AXUIElementCopyAttributeValue(element, kAXTitleAttribute as CFString, &title)
      if role as? String == kAXButtonRole, title as? String == arguments[2] { return element }
      guard depth < 12 else { return nil }
      var children: CFTypeRef?
      AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &children)
      for child in (children as? [AXUIElement]) ?? [] { if let found = find(child, depth: depth + 1) { return found } }
      return nil
    }
    guard let button = find(AXUIElementCreateApplication(pid), depth: 0) else {
      FileHandle.standardError.write(Data("no button \(arguments[2])\n".utf8))
      exit(1)
    }
    exit(AXUIElementPerformAction(button, kAXPressAction as CFString) == .success ? 0 : 1)
  case "tap":
    guard arguments.count >= 4, let x = Double(arguments[2]), let y = Double(arguments[3]), let id = app.bundleIdentifier else { exit(2) }
    DistributedNotificationCenter.default().postNotificationName(
      Notification.Name("com.lobehub.remote.test-click"), object: id, userInfo: ["x": x, "y": y], deliverImmediately: true)
  case "click":
    guard arguments.count >= 5, let window = Int64(arguments[2]), let x = Double(arguments[3]), let y = Double(arguments[4]) else { exit(2) }
    let point = CGPoint(x: x, y: y)
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
      let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)!
      event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: window)
      event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: window)
      event.setIntegerValueField(.mouseEventClickState, value: 1)
      event.postToPid(pid)
      usleep(60_000)
    }
  default:
    exit(2)
  }
  usleep(100_000)
  exit(0)
}
