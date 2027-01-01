#pragma once

#include <array>
#include <cstdint>
#include <set>

namespace lobe {

enum class MouseButton { Left = 0, Right = 1, Middle = 2 };

// Where SendInput's absolute coordinates (0..65535 over all displays, MOUSEEVENTF_VIRTUALDESK) put a
// point given in units of the primary display, which sits at 0,0: a point beyond it (a window on a
// display to its left or right) lands there, not on the primary display's edge.
struct VirtualDesk {
  int primaryWidth = 1, primaryHeight = 1;
  int left = 0, top = 0, width = 1, height = 1;
};
std::array<long, 2> AbsoluteOnDesk(double x, double y, const VirtualDesk &desk);

// Mouse and keyboard through SendInput. Points are in units of the primary display (0..1 on it);
// keys are PC/AT set-1 scan codes (0xE0xx for extended keys), so the Windows keyboard layout and
// input method decide what they type. Everything still held is released by Close().
class DisplayInput {
 public:
  ~DisplayInput();

  void Move(double x, double y);
  void Button(MouseButton button, bool down, double x, double y);
  // Pixel deltas with WheelEvent's sign (positive dy scrolls down).
  void Wheel(double dx, double dy, double x, double y);
  // A second down without an up is an autorepeat.
  void Key(uint32_t scanCode, bool down);
  void Close();

 private:
  void ReleaseRefused();

  bool closed_ = false;
  std::array<bool, 3> buttons_{};
  std::set<uint32_t> heldKeys_;
  // Key releases SendInput turned away, tried again before the next key and at Close().
  std::set<uint32_t> refusedUps_;
  // Wheel travel below one unit of mouseData, kept for the next event.
  double wheelX_ = 0;
  double wheelY_ = 0;
};

}  // namespace lobe
