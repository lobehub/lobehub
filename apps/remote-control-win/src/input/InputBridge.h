#pragma once

#include <cstdint>
#include <memory>

#include "stream/StreamProtocol.h"

namespace lobe::input {

enum class Button { Left = 0, Right = 1, Middle = 2 };

// Where input goes: the primary display's mouse and keyboard. Points are 0..1 of that display.
class InputTarget {
 public:
  virtual ~InputTarget() = default;
  virtual void Move(double x, double y) = 0;
  virtual void Button(Button button, bool down, double x, double y) = 0;
  virtual void Wheel(double dx, double dy, double x, double y) = 0;
  virtual void Key(uint32_t scanCode, bool down) = 0;
  // Lets go of everything still held.
  virtual void Close() = 0;
};

// SendInput on the desktop this process runs on (lobe::DisplayInput of electron-win-stream).
std::unique_ptr<InputTarget> OpenDesktopInput();

// Applies the viewer's validated input to the desktop, as host/displayInputBridge.ts does: a touch
// screen viewer's finger drives the left button, keys go by scan code. Everything still held is
// released when the bridge goes away.
class InputBridge {
 public:
  explicit InputBridge(std::unique_ptr<InputTarget> target);
  ~InputBridge();
  void Apply(const stream::InputMessage &message);

 private:
  std::unique_ptr<InputTarget> target_;
};

}  // namespace lobe::input
