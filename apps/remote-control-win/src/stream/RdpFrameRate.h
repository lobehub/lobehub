#pragma once

#include <cstdint>
#include <optional>

namespace lobe::stream {

// Windows composes a Remote Desktop session at 30 fps unless DWMFRAMEINTERVAL (Terminal
// Server\WinStations) says otherwise; 15 makes it 60. It is read as each connection starts, a
// reconnection to a signed-in session too.
constexpr uint32_t kSixtyFpsInterval = 15;

// The value there now, and whether this program wrote it.
struct FrameInterval {
  std::optional<uint32_t> value;
  bool ours = false;
};

struct FrameIntervalPlan {
  enum class Step { Keep, Write, Remove };
  Step step = Step::Keep;
  // Whether the value is ours once the step is taken.
  bool ours = false;
};

// What to do for a viewer asking for `fps` (30 or 60): write 60 where Windows has its default, take
// back only a 60 this program wrote, and leave a value someone else set as it is.
FrameIntervalPlan PlanFrameRate(int fps, FrameInterval now);

// Whether sessions get `fps` with `value` there.
bool FrameRateInEffect(int fps, std::optional<uint32_t> value);

}  // namespace lobe::stream
