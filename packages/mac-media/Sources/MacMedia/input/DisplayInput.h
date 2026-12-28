#pragma once

#import <CoreGraphics/CoreGraphics.h>

#include <cstdint>
#include <set>

namespace lobestream {

enum class MouseButton { Left = 0, Right = 1, Middle = 2 };

// Injects mouse and keyboard input into the macOS session with CGEventPost, as if from hardware.
// Points are 0..1 of the main display, or global points (top-left origin, any display) once
// UseGlobalPoints() is called. Modifier state is tracked here and stamped on every event,
// and whatever is still held is released on Close(), so an ended session cannot leave a key down.
// Needs the Accessibility permission; without it the system drops the events silently.
class DisplayInput {
 public:
  static bool HasAccessibilityAccess();
  // Asks for Accessibility: prompts and lists the app under Privacy & Security → Accessibility.
  static bool RequestAccessibilityAccess();
  // What a keyboard sets on this key's events besides the modifiers: Fn on the function and
  // navigation keys, numeric pad on the keypad and the arrows. Shortcuts are recorded with them.
  static CGEventFlags HardwareFlags(uint16_t keyCode);

  DisplayInput();
  ~DisplayInput();

  void MouseMove(double x, double y);
  void MouseButtonEvent(MouseButton button, bool down, double x, double y);
  // Pixel deltas with the browser's sign (positive dy scrolls the content up, i.e. down the page).
  void Wheel(double dx, double dy, double x, double y);
  // `keyCode` is a macOS virtual key code (kVK_*). A down while already down is an autorepeat.
  void Key(uint16_t keyCode, bool down);
  void Close();
  void UseGlobalPoints() { globalPoints_ = true; }

 private:
  CGPoint ToGlobal(double x, double y) const;
  void PostMouse(CGEventType type, CGMouseButton button, int clickState);
  void Post(CGEventRef event, CGEventFlags extra = 0);
  CGEventFlags ModifierFlags() const;

  CGEventSourceRef source_ = nullptr;
  CGPoint position_ = CGPointZero;
  bool buttons_[3] = {false, false, false};
  std::set<uint16_t> heldKeys_;
  // Click counting for double and triple clicks.
  double lastClickUs_ = 0;
  CGPoint lastClickPoint_ = CGPointZero;
  int lastClickButton_ = -1;
  int clickCount_ = 0;
  bool closed_ = false;
  bool globalPoints_ = false;
};

}  // namespace lobestream
