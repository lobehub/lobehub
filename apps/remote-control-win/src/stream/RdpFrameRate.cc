#include "stream/RdpFrameRate.h"

namespace lobe::stream {

FrameIntervalPlan PlanFrameRate(int fps, FrameInterval now) {
  // Ours only while it is still the 60 this program wrote.
  bool ours = now.ours && now.value == kSixtyFpsInterval;
  if (fps == 60) {
    if (!now.value) return {FrameIntervalPlan::Step::Write, true};
    return {FrameIntervalPlan::Step::Keep, ours};
  }
  if (ours) return {FrameIntervalPlan::Step::Remove, false};
  return {FrameIntervalPlan::Step::Keep, false};
}

bool FrameRateInEffect(int fps, std::optional<uint32_t> value) {
  return fps == 60 ? value == kSixtyFpsInterval : !value.has_value();
}

}  // namespace lobe::stream
