#pragma once

#import <CoreGraphics/CoreGraphics.h>

#include <cstdint>
#include <set>

namespace lobestream {

enum class MouseButton { Left = 0, Right = 1, Middle = 2 };
// A trackpad scroll's or gesture's phase; None for a mouse wheel and the single-event gestures.
enum class InputPhase { None, Began, Changed, Ended, Cancelled, MayBegin };
// The scroll that coasts on after the fingers lift.
enum class MomentumPhase { None, Began, Changed, Ended };
enum class GestureKind { Magnify, Rotate, SmartMagnify, Swipe };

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
  // The events a trackpad gives (retained, at no location): a scroll with its phases, and the
  // gestures AppKit turns into magnify, rotate, smartMagnify and swipe. Swipe takes -1, 0 or 1 an axis.
  static CGEventRef MakeScroll(CGEventSourceRef source, double dx, double dy, InputPhase phase,
                               MomentumPhase momentum);
  static CGEventRef MakeGesture(CGEventSourceRef source, GestureKind kind, InputPhase phase, double value,
                                double swipeX, double swipeY);

  DisplayInput();
  ~DisplayInput();

  void MouseMove(double x, double y);
  void MouseButtonEvent(MouseButton button, bool down, double x, double y);
  // Pixel deltas with the browser's sign (positive dy scrolls the content up, i.e. down the page).
  void Wheel(double dx, double dy, double x, double y, InputPhase phase = InputPhase::None,
             MomentumPhase momentum = MomentumPhase::None);
  // Goes to the app in front, as a trackpad's does: a pinch over a window the person has not
  // clicked into yet does nothing on a real Mac either.
  void Gesture(GestureKind kind, InputPhase phase, double value, double swipeX, double swipeY, double x, double y);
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
