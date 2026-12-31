#include <gtest/gtest.h>

#include "stream/RdpFrameRate.h"

using namespace lobe::stream;
using Step = FrameIntervalPlan::Step;

TEST(RdpFrameRate, WritesSixtyWhereWindowsHasItsDefault) {
  auto plan = PlanFrameRate(60, {std::nullopt, false});
  EXPECT_EQ(plan.step, Step::Write);
  EXPECT_TRUE(plan.ours);
  EXPECT_TRUE(FrameRateInEffect(60, kSixtyFpsInterval));
  EXPECT_FALSE(FrameRateInEffect(60, std::nullopt));
}

TEST(RdpFrameRate, KeepsSixtyAlreadyThere) {
  auto ours = PlanFrameRate(60, {kSixtyFpsInterval, true});
  EXPECT_EQ(ours.step, Step::Keep);
  EXPECT_TRUE(ours.ours);
  auto someoneElses = PlanFrameRate(60, {kSixtyFpsInterval, false});
  EXPECT_EQ(someoneElses.step, Step::Keep);
  EXPECT_FALSE(someoneElses.ours) << "not ours to remove later";
}

// Someone set the PC's own value (an administrator, a tuning guide): it stays as they left it.
TEST(RdpFrameRate, LeavesSomeoneElsesValueAlone) {
  EXPECT_EQ(PlanFrameRate(60, {40u, false}).step, Step::Keep);
  EXPECT_EQ(PlanFrameRate(30, {40u, false}).step, Step::Keep);
  EXPECT_EQ(PlanFrameRate(30, {kSixtyFpsInterval, false}).step, Step::Keep);
  // Ours once, changed since by someone else: theirs now.
  auto changed = PlanFrameRate(30, {40u, true});
  EXPECT_EQ(changed.step, Step::Keep);
  EXPECT_FALSE(changed.ours);
  EXPECT_FALSE(FrameRateInEffect(30, 40u));
}

TEST(RdpFrameRate, TakesBackOnlyTheSixtyItWrote) {
  auto plan = PlanFrameRate(30, {kSixtyFpsInterval, true});
  EXPECT_EQ(plan.step, Step::Remove);
  EXPECT_FALSE(plan.ours);
  EXPECT_EQ(PlanFrameRate(30, {std::nullopt, false}).step, Step::Keep);
  EXPECT_TRUE(FrameRateInEffect(30, std::nullopt));
}
