#pragma once

#include <array>
#include <cstdint>
#include <set>

namespace lobe {

enum class MouseButton { Left = 0, Right = 1, Middle = 2 };

// Mouse and keyboard on the primary display through SendInput. Points are 0..1 of that display;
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
