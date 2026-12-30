#include <gtest/gtest.h>

#include <string>
#include <vector>

#include "input/InputBridge.h"

using lobe::stream::InputMessage;
namespace in = lobe::stream::input;
namespace target = lobe::input;

namespace {

struct Recording : target::InputTarget {
  std::vector<std::string> *calls;
  explicit Recording(std::vector<std::string> *log) : calls(log) {}
  void Move(double x, double y) override { calls->push_back("move " + std::to_string(x) + " " + std::to_string(y)); }
  void Button(target::Button button, bool down, double, double) override {
    calls->push_back(std::string("button ") + std::to_string(static_cast<int>(button)) + (down ? " down" : " up"));
  }
  void Wheel(double dx, double dy, double, double) override { calls->push_back("wheel " + std::to_string(dx) + " " + std::to_string(dy)); }
  void Key(uint32_t scanCode, bool down) override { calls->push_back("key " + std::to_string(scanCode) + (down ? " down" : " up")); }
  void Close() override { calls->push_back("close"); }
};

}  // namespace

TEST(InputBridge, AppliesTheViewersInputToTheDesktop) {
  std::vector<std::string> calls;
  {
    target::InputBridge bridge(std::make_unique<Recording>(&calls));
    bridge.Apply(InputMessage{in::MouseMove{1, 0.5, 0.25}});
    bridge.Apply(InputMessage{in::Mouse{in::Button::Right, true, 2, 0.5, 0.25}});
    bridge.Apply(InputMessage{in::Wheel{0, 120, 3, 0.5, 0.5}});
    bridge.Apply(InputMessage{in::Key{"KeyA", true, 4}});
    bridge.Apply(InputMessage{in::Key{"Fn", true, 5}});
    bridge.Apply(InputMessage{in::Touch{in::TouchPhase::Down, 6, 0.1, 0.2}});
    bridge.Apply(InputMessage{in::Touch{in::TouchPhase::Move, 7, 0.3, 0.4}});
    bridge.Apply(InputMessage{in::Other{8}});
  }
  std::vector<std::string> expected = {
      "move 0.500000 0.250000", "button 1 down",          "wheel 0.000000 120.000000", "key 30 down",
      "button 0 down",          "move 0.300000 0.400000", "close",
  };
  EXPECT_EQ(calls, expected);
}
