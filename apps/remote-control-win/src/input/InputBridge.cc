#include "input/InputBridge.h"

#include "DisplayInput.h"
#include "input/ScanCodes.h"

namespace lobe::input {
namespace {

class DesktopInput : public InputTarget {
 public:
  void Move(double x, double y) override { input_.Move(x, y); }
  void Button(input::Button button, bool down, double x, double y) override {
    input_.Button(static_cast<MouseButton>(static_cast<int>(button)), down, x, y);
  }
  void Wheel(double dx, double dy, double x, double y) override { input_.Wheel(dx, dy, x, y); }
  void Key(uint32_t scanCode, bool down) override { input_.Key(scanCode, down); }
  void Close() override { input_.Close(); }

 private:
  DisplayInput input_;
};

Button ButtonOf(stream::input::Button button) {
  switch (button) {
    case stream::input::Button::Right: return Button::Right;
    case stream::input::Button::Middle: return Button::Middle;
    case stream::input::Button::Left: break;
  }
  return Button::Left;
}

}  // namespace

std::unique_ptr<InputTarget> OpenDesktopInput() { return std::make_unique<DesktopInput>(); }

InputBridge::InputBridge(std::unique_ptr<InputTarget> target) : target_(std::move(target)) {}

InputBridge::~InputBridge() { target_->Close(); }

void InputBridge::Apply(const stream::InputMessage &message) {
  namespace in = stream::input;
  if (auto *mouse = std::get_if<in::Mouse>(&message)) {
    target_->Button(ButtonOf(mouse->button), mouse->down, mouse->x, mouse->y);
  } else if (auto *move = std::get_if<in::MouseMove>(&message)) {
    target_->Move(move->x, move->y);
  } else if (auto *wheel = std::get_if<in::Wheel>(&message)) {
    target_->Wheel(wheel->dx, wheel->dy, wheel->x, wheel->y);
  } else if (auto *key = std::get_if<in::Key>(&message)) {
    if (auto scanCode = ScanCodeForCode(key->code)) target_->Key(*scanCode, key->down);
  } else if (auto *touch = std::get_if<in::Touch>(&message)) {
    if (touch->phase == in::TouchPhase::Move) target_->Move(touch->x, touch->y);
    else target_->Button(Button::Left, touch->phase == in::TouchPhase::Down, touch->x, touch->y);
  }
}

}  // namespace lobe::input
