#include "DisplayInput.h"

#include <windows.h>

#include <algorithm>
#include <cmath>


namespace lobe {
namespace {

// About what Chromium scrolls for one wheel notch (WHEEL_DELTA): 100 pixels.
constexpr double kWheelUnitsPerPixel = WHEEL_DELTA / 100.0;

VirtualDesk Desk() {
  VirtualDesk desk;
  desk.primaryWidth = GetSystemMetrics(SM_CXSCREEN);
  desk.primaryHeight = GetSystemMetrics(SM_CYSCREEN);
  desk.left = GetSystemMetrics(SM_XVIRTUALSCREEN);
  desk.top = GetSystemMetrics(SM_YVIRTUALSCREEN);
  desk.width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
  desk.height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  return desk;
}

// SendInput returns 0 when User Interface Privilege Isolation turns the input away: a window of a
// process running elevated (Task Manager, an administrator's app) is in front.
bool SendMouse(LONG dx, LONG dy, DWORD flags, DWORD data = 0) {
  INPUT input{};
  input.type = INPUT_MOUSE;
  input.mi.dx = dx;
  input.mi.dy = dy;
  input.mi.dwFlags = flags;
  input.mi.mouseData = data;
  return SendInput(1, &input, sizeof(INPUT)) == 1;
}

void MoveTo(double x, double y) {
  auto [dx, dy] = AbsoluteOnDesk(x, y, Desk());
  SendMouse(dx, dy, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
}

bool SendKey(uint32_t scanCode, bool down) {
  INPUT input{};
  input.type = INPUT_KEYBOARD;
  input.ki.wScan = static_cast<WORD>(scanCode & 0xff);
  input.ki.dwFlags = KEYEVENTF_SCANCODE | (scanCode > 0xff ? KEYEVENTF_EXTENDEDKEY : 0) |
                     (down ? 0 : KEYEVENTF_KEYUP);
  return SendInput(1, &input, sizeof(INPUT)) == 1;
}

DWORD ButtonFlag(MouseButton button, bool down) {
  switch (button) {
    case MouseButton::Left:
      return down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
    case MouseButton::Right:
      return down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
    case MouseButton::Middle:
      return down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
  }
  return 0;
}

// Whole units of mouseData from the travel so far; the rest waits for the next event.
LONG TakeWheelUnits(double &pending) {
  double whole = std::trunc(pending);
  pending -= whole;
  return static_cast<LONG>(whole);
}

}  // namespace

std::array<long, 2> AbsoluteOnDesk(double x, double y, const VirtualDesk &desk) {
  auto axis = [](double unit, int primary, int origin, int span) {
    if (!std::isfinite(unit)) unit = 0;
    double pixel = unit * std::max(1, primary);
    double absolute = (pixel - origin) / std::max(1, span) * 65535.0;
    return static_cast<long>(std::lround(std::fmin(65535.0, std::fmax(0.0, absolute))));
  };
  return {axis(x, desk.primaryWidth, desk.left, desk.width), axis(y, desk.primaryHeight, desk.top, desk.height)};
}

DisplayInput::~DisplayInput() { Close(); }

void DisplayInput::Move(double x, double y) {
  if (closed_) return;
  MoveTo(x, y);
}

void DisplayInput::Button(MouseButton button, bool down, double x, double y) {
  if (closed_) return;
  auto index = static_cast<size_t>(button);
  if (buttons_[index] == down) return;
  MoveTo(x, y);
  // A button counts as down only once Windows took the press, and stays down until it takes the
  // release, so a refused release is sent again by the next one or by Close().
  if (SendMouse(0, 0, ButtonFlag(button, down))) buttons_[index] = down;
}

void DisplayInput::Wheel(double dx, double dy, double x, double y) {
  if (closed_ || !std::isfinite(dx) || !std::isfinite(dy)) return;
  MoveTo(x, y);
  wheelY_ += -dy * kWheelUnitsPerPixel;
  wheelX_ += dx * kWheelUnitsPerPixel;
  if (LONG units = TakeWheelUnits(wheelY_)) SendMouse(0, 0, MOUSEEVENTF_WHEEL, static_cast<DWORD>(units));
  if (LONG units = TakeWheelUnits(wheelX_)) SendMouse(0, 0, MOUSEEVENTF_HWHEEL, static_cast<DWORD>(units));
}

void DisplayInput::Key(uint32_t scanCode, bool down) {
  if (closed_ || scanCode == 0) return;
  ReleaseRefused();
  if (down) {
    if (SendKey(scanCode, true)) heldKeys_.insert(scanCode);
    return;
  }
  if (heldKeys_.count(scanCode) == 0) return;
  heldKeys_.erase(scanCode);
  // A release turned away (an elevated window came to the front mid-chord) is tried again on the
  // next key and at Close(), so the key is not left down on this PC.
  if (!SendKey(scanCode, false)) refusedUps_.insert(scanCode);
}

void DisplayInput::ReleaseRefused() {
  for (auto it = refusedUps_.begin(); it != refusedUps_.end();) {
    if (SendKey(*it, false)) it = refusedUps_.erase(it);
    else ++it;
  }
}

void DisplayInput::Close() {
  if (closed_) return;
  for (uint32_t scanCode : heldKeys_) SendKey(scanCode, false);
  heldKeys_.clear();
  ReleaseRefused();
  refusedUps_.clear();
  for (size_t index = 0; index < buttons_.size(); index++) {
    if (buttons_[index]) SendMouse(0, 0, ButtonFlag(static_cast<MouseButton>(index), false));
    buttons_[index] = false;
  }
  closed_ = true;
}

}  // namespace lobe
