#import "DisplayInput.h"

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

#include <cmath>
#include <vector>

#import "VideoEncoder.h"

namespace lobestream {

namespace {

// Two clicks closer than this (points) and NSEvent.doubleClickInterval count as one double click.
constexpr double kClickSlop = 5;

struct ModifierKey {
  uint16_t keyCode;
  CGEventFlags flag;
};

// kVK_Command, kVK_RightCommand, kVK_Shift, kVK_RightShift, kVK_Option, kVK_RightOption,
// kVK_Control, kVK_RightControl, kVK_Function.
constexpr ModifierKey kModifiers[] = {
    {55, kCGEventFlagMaskCommand},   {54, kCGEventFlagMaskCommand},   {56, kCGEventFlagMaskShift},
    {60, kCGEventFlagMaskShift},     {58, kCGEventFlagMaskAlternate}, {61, kCGEventFlagMaskAlternate},
    {59, kCGEventFlagMaskControl},   {62, kCGEventFlagMaskControl},   {63, kCGEventFlagMaskSecondaryFn},
};

const ModifierKey *FindModifier(uint16_t keyCode) {
  for (const auto &modifier : kModifiers) {
    if (modifier.keyCode == keyCode) return &modifier;
  }
  return nullptr;
}

CGMouseButton ToCGButton(MouseButton button) {
  switch (button) {
    case MouseButton::Left:
      return kCGMouseButtonLeft;
    case MouseButton::Right:
      return kCGMouseButtonRight;
    case MouseButton::Middle:
      return kCGMouseButtonCenter;
  }
  return kCGMouseButtonLeft;
}

CGEventType ButtonEventType(MouseButton button, bool down) {
  switch (button) {
    case MouseButton::Left:
      return down ? kCGEventLeftMouseDown : kCGEventLeftMouseUp;
    case MouseButton::Right:
      return down ? kCGEventRightMouseDown : kCGEventRightMouseUp;
    case MouseButton::Middle:
      return down ? kCGEventOtherMouseDown : kCGEventOtherMouseUp;
  }
  return kCGEventLeftMouseUp;
}

double Clamp01(double value) { return std::isfinite(value) ? std::fmin(1, std::fmax(0, value)) : 0; }

}  // namespace

bool DisplayInput::HasAccessibilityAccess() { return AXIsProcessTrusted(); }

namespace {

// CGEvent's scroll phase values (CGScrollPhase), one per InputPhase; momentum's (CGMomentumScrollPhase).
int64_t ScrollPhaseValue(InputPhase phase) {
  switch (phase) {
    case InputPhase::None: return 0;
    case InputPhase::Began: return kCGScrollPhaseBegan;
    case InputPhase::Changed: return kCGScrollPhaseChanged;
    case InputPhase::Ended: return kCGScrollPhaseEnded;
    case InputPhase::Cancelled: return kCGScrollPhaseCancelled;
    case InputPhase::MayBegin: return kCGScrollPhaseMayBegin;
  }
  return 0;
}

int64_t MomentumValue(MomentumPhase momentum) {
  switch (momentum) {
    case MomentumPhase::None: return kCGMomentumScrollPhaseNone;
    case MomentumPhase::Began: return kCGMomentumScrollPhaseBegin;
    case MomentumPhase::Changed: return kCGMomentumScrollPhaseContinue;
    case MomentumPhase::Ended: return kCGMomentumScrollPhaseEnd;
  }
  return 0;
}

// A trackpad's gestures reach apps as one undocumented event type whose fields say which gesture
// it is (an IOHIDEventType) and carry its values; AppKit turns it into NSEvent's magnify, rotate,
// smartMagnify and swipe. The phase uses IOHIDEventPhaseBits, the scroll phase's values.
constexpr CGEventType kGestureEventType = (CGEventType)29;
constexpr CGEventField kGestureHIDType = (CGEventField)110;
constexpr CGEventField kGestureZoomValue = (CGEventField)113;
constexpr CGEventField kGestureRotationValue = (CGEventField)114;
constexpr CGEventField kGestureSwipeMask = (CGEventField)115;
constexpr CGEventField kGesturePhase = (CGEventField)132;
// IOHIDEventType: kIOHIDEventTypeRotation, Zoom, NavigationSwipe, ZoomToggle.
constexpr int64_t kHIDRotation = 5, kHIDZoom = 8, kHIDNavigationSwipe = 16, kHIDZoomToggle = 22;
// IOHIDSwipeMask: up, down, left, right; AppKit reports up as deltaY 1 and left as deltaX 1.
constexpr int64_t kSwipeUp = 1, kSwipeDown = 2, kSwipeLeft = 4, kSwipeRight = 8;

}  // namespace

CGEventRef DisplayInput::MakeScroll(CGEventSourceRef source, double dx, double dy, InputPhase phase,
                                    MomentumPhase momentum) {
  CGEventRef event = CGEventCreateScrollWheelEvent2(source, kCGScrollEventUnitPixel, 2, (int32_t)std::lround(-dy),
                                                    (int32_t)std::lround(-dx), 0);
  if (!event) return nullptr;
  CGEventSetIntegerValueField(event, kCGScrollWheelEventScrollPhase, ScrollPhaseValue(phase));
  CGEventSetIntegerValueField(event, kCGScrollWheelEventMomentumPhase, MomentumValue(momentum));
  return event;
}

CGEventRef DisplayInput::MakeGesture(CGEventSourceRef source, GestureKind kind, InputPhase phase, double value,
                                     double swipeX, double swipeY) {
  CGEventRef event = CGEventCreate(source);
  if (!event) return nullptr;
  CGEventSetType(event, kGestureEventType);
  switch (kind) {
    case GestureKind::Magnify:
      CGEventSetIntegerValueField(event, kGestureHIDType, kHIDZoom);
      CGEventSetDoubleValueField(event, kGestureZoomValue, value);
      break;
    case GestureKind::Rotate:
      CGEventSetIntegerValueField(event, kGestureHIDType, kHIDRotation);
      CGEventSetDoubleValueField(event, kGestureRotationValue, value);
      break;
    case GestureKind::SmartMagnify:
      CGEventSetIntegerValueField(event, kGestureHIDType, kHIDZoomToggle);
      break;
    case GestureKind::Swipe: {
      int64_t mask = swipeX > 0 ? kSwipeLeft : swipeX < 0 ? kSwipeRight : swipeY > 0 ? kSwipeUp : swipeY < 0 ? kSwipeDown : 0;
      CGEventSetIntegerValueField(event, kGestureHIDType, kHIDNavigationSwipe);
      CGEventSetIntegerValueField(event, kGestureSwipeMask, mask);
      break;
    }
  }
  CGEventSetIntegerValueField(event, kGesturePhase, ScrollPhaseValue(phase));
  return event;
}

CGEventFlags DisplayInput::HardwareFlags(uint16_t keyCode) {
  switch (keyCode) {
    // F1–F20.
    case 122: case 120: case 99: case 118: case 96: case 97: case 98: case 100: case 101: case 109:
    case 103: case 111: case 105: case 107: case 113: case 106: case 64: case 79: case 80: case 90:
    // Help, Home, Page Up, Forward Delete, End, Page Down.
    case 114: case 115: case 116: case 117: case 119: case 121:
      return kCGEventFlagMaskSecondaryFn;
    // The arrows: both, as the keyboard reports them.
    case 123: case 124: case 125: case 126:
      return kCGEventFlagMaskSecondaryFn | kCGEventFlagMaskNumericPad;
    // The keypad: . * + Clear / Enter - = 0–9.
    case 65: case 67: case 69: case 71: case 75: case 76: case 78: case 81:
    case 82: case 83: case 84: case 85: case 86: case 87: case 88: case 89: case 91: case 92:
      return kCGEventFlagMaskNumericPad;
    default:
      return 0;
  }
}

bool DisplayInput::RequestAccessibilityAccess() {
  return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef) @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @YES});
}

DisplayInput::DisplayInput() : source_(CGEventSourceCreate(kCGEventSourceStateHIDSystemState)) {
  // The Mac's own user keeps full control while a viewer types or moves the mouse.
  if (source_) CGEventSourceSetLocalEventsSuppressionInterval(source_, 0);
  CGEventRef current = CGEventCreate(nullptr);
  if (current) {
    position_ = CGEventGetLocation(current);
    CFRelease(current);
  }
}

DisplayInput::~DisplayInput() {
  Close();
  if (source_) CFRelease(source_);
}

CGPoint DisplayInput::ToGlobal(double x, double y) const {
  if (globalPoints_) return CGPointMake(x, y);
  CGRect bounds = CGDisplayBounds(CGMainDisplayID());
  // The last point is the far edge minus one: CGEvents at width/height land on the next display.
  return CGPointMake(bounds.origin.x + Clamp01(x) * (bounds.size.width - 1),
                     bounds.origin.y + Clamp01(y) * (bounds.size.height - 1));
}

CGEventFlags DisplayInput::ModifierFlags() const {
  CGEventFlags flags = 0;
  for (uint16_t keyCode : heldKeys_) {
    if (const ModifierKey *modifier = FindModifier(keyCode)) flags |= modifier->flag;
  }
  return flags;
}

void DisplayInput::Post(CGEventRef event, CGEventFlags extra) {
  if (!event) return;
  CGEventSetFlags(event, ModifierFlags() | extra);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

void DisplayInput::PostMouse(CGEventType type, CGMouseButton button, int clickState) {
  CGEventRef event = CGEventCreateMouseEvent(source_, type, position_, button);
  if (event && clickState > 0) CGEventSetIntegerValueField(event, kCGMouseEventClickState, clickState);
  Post(event);
}

void DisplayInput::MouseMove(double x, double y) {
  if (closed_) return;
  position_ = ToGlobal(x, y);
  // While a button is held the window server expects drags, which is what selects text or moves a
  // window; a plain move would look like the button was released.
  if (buttons_[0]) PostMouse(kCGEventLeftMouseDragged, kCGMouseButtonLeft, 0);
  else if (buttons_[1]) PostMouse(kCGEventRightMouseDragged, kCGMouseButtonRight, 0);
  else if (buttons_[2]) PostMouse(kCGEventOtherMouseDragged, kCGMouseButtonCenter, 0);
  else PostMouse(kCGEventMouseMoved, kCGMouseButtonLeft, 0);
}

void DisplayInput::MouseButtonEvent(MouseButton button, bool down, double x, double y) {
  if (closed_) return;
  int index = (int)button;
  if (buttons_[index] == down) return;
  position_ = ToGlobal(x, y);
  if (down) {
    double now = NowUs();
    bool sameSpot = std::hypot(position_.x - lastClickPoint_.x, position_.y - lastClickPoint_.y) <= kClickSlop;
    bool quick = now - lastClickUs_ <= NSEvent.doubleClickInterval * 1e6;
    clickCount_ = lastClickButton_ == index && sameSpot && quick ? clickCount_ + 1 : 1;
    lastClickUs_ = now;
    lastClickPoint_ = position_;
    lastClickButton_ = index;
  }
  buttons_[index] = down;
  PostMouse(ButtonEventType(button, down), ToCGButton(button), lastClickButton_ == index ? clickCount_ : 1);
}

void DisplayInput::Wheel(double dx, double dy, double x, double y, InputPhase phase, MomentumPhase momentum) {
  if (closed_ || !std::isfinite(dx) || !std::isfinite(dy)) return;
  position_ = ToGlobal(x, y);
  CGEventRef event = MakeScroll(source_, dx, dy, phase, momentum);
  if (!event) return;
  CGEventSetLocation(event, position_);
  Post(event);
}

void DisplayInput::Gesture(GestureKind kind, InputPhase phase, double value, double swipeX, double swipeY, double x,
                           double y) {
  if (closed_ || !std::isfinite(value)) return;
  position_ = ToGlobal(x, y);
  CGEventRef event = MakeGesture(source_, kind, phase, value, swipeX, swipeY);
  if (!event) return;
  CGEventSetLocation(event, position_);
  Post(event);
}

void DisplayInput::Key(uint16_t keyCode, bool down) {
  if (closed_) return;
  bool held = heldKeys_.count(keyCode) > 0;
  if (!down && !held) return;
  const ModifierKey *modifier = FindModifier(keyCode);
  if (modifier && down == held) return;
  if (down) heldKeys_.insert(keyCode);
  else heldKeys_.erase(keyCode);

  CGEventRef event = CGEventCreateKeyboardEvent(source_, keyCode, down);
  if (!event) return;
  // Hardware reports modifier keys as flag changes; apps read the state from the flags.
  if (modifier) CGEventSetType(event, kCGEventFlagsChanged);
  else if (down && held) CGEventSetIntegerValueField(event, kCGKeyboardEventAutorepeat, 1);
  // A global shortcut on F1 is recorded with Fn, as the keyboard sends it, and only matches with it.
  Post(event, modifier ? 0 : HardwareFlags(keyCode));
}

void DisplayInput::Close() {
  if (closed_) return;
  constexpr MouseButton kButtons[] = {MouseButton::Left, MouseButton::Right, MouseButton::Middle};
  for (MouseButton button : kButtons) {
    if (!buttons_[(int)button]) continue;
    buttons_[(int)button] = false;
    PostMouse(ButtonEventType(button, false), ToCGButton(button), 1);
  }
  // Non-modifier keys first, so the last ones go up with the modifiers they were pressed with.
  std::vector<uint16_t> keys(heldKeys_.begin(), heldKeys_.end());
  for (int pass = 0; pass < 2; pass++) {
    for (uint16_t keyCode : keys) {
      if ((FindModifier(keyCode) != nullptr) == (pass == 1)) Key(keyCode, false);
    }
  }
  closed_ = true;
}

}  // namespace lobestream
