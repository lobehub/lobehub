#include <gtest/gtest.h>

#include "stream/Policy.h"

using namespace lobe::stream;

// Cases from the TypeScript tests (congestion/__tests__/aimd.test.ts, sources/__tests__/
// display.test.ts, transport/__tests__/link.test.ts), so both publishers behave the same.

namespace {
const CongestionSignal kClean{0, 100, 0, 100};
}

TEST(Aimd, ClimbsAboutFivePercentPerSecondAndStopsAtTheCeiling) {
  Aimd aimd({8'000'000, 9'000'000, 1'000'000});
  uint32_t bitrate = 0;
  for (int t = 100; t <= 1000; t += 100) bitrate = aimd.Update(kClean, t);
  EXPECT_GT(bitrate, 8'350'000u);
  EXPECT_LT(bitrate, 8'450'000u);
  for (int t = 1100; t <= 20'000; t += 100) bitrate = aimd.Update(kClean, t);
  EXPECT_EQ(bitrate, 9'000'000u);
}

TEST(Aimd, CutsOnLossThenHoldsOffBriefly) {
  Aimd aimd({8'000'000, 20'000'000, 1'000'000});
  CongestionSignal lossy{0, 100, 10, 90};
  EXPECT_EQ(aimd.Update(lossy, 100), 6'800'000u);
  EXPECT_EQ(aimd.Update(lossy, 200), 6'800'000u);
  EXPECT_EQ(aimd.Update(lossy, 500), 5'780'000u);
}

TEST(Aimd, CutsWhenDelayKeepsRisingNotOnOneBlip) {
  Aimd aimd({8'000'000, 20'000'000, 1'000'000});
  CongestionSignal rising{8, 100, 0, 100};
  EXPECT_GE(aimd.Update(rising, 100), 8'000'000u);
  EXPECT_EQ(aimd.Update(rising, 200), 6'800'000u);
}

TEST(Aimd, FollowsNewLimits) {
  Aimd lower({40'000'000, 100'000'000, 2'000'000});
  lower.SetLimits({5'000'000, 5'000'000, 2'000'000});
  EXPECT_EQ(lower.current(), 5'000'000u);
  EXPECT_EQ(lower.Update(kClean, 100), 5'000'000u);

  Aimd heldByCeiling({2'000'000, 2'000'000, 1'000'000});
  heldByCeiling.SetLimits({12'000'000, 25'000'000, 1'000'000});
  EXPECT_EQ(heldByCeiling.current(), 12'000'000u);

  Aimd heldByNetwork({8'000'000, 10'000'000, 1'000'000});
  heldByNetwork.Update({0, 100, 10, 90}, 100);
  heldByNetwork.SetLimits({12'000'000, 25'000'000, 1'000'000});
  EXPECT_EQ(heldByNetwork.current(), 6'800'000u);
}

TEST(Aimd, NeverGoesBelowTheFloor) {
  Aimd aimd({1'200'000, 20'000'000, 1'000'000});
  uint32_t bitrate = 0;
  for (int t = 100; t <= 5000; t += 100) bitrate = aimd.Update({0, 100, 50, 50}, t);
  EXPECT_EQ(bitrate, 1'000'000u);
}

TEST(Bitrate, ProfilesCeilingsAndPacing) {
  EXPECT_EQ(DisplayBitrate(Link::Lan).max, 100'000'000);
  EXPECT_EQ(DisplayBitrate(Link::Direct).initial, 12'000'000);
  EXPECT_EQ(DisplayBitrate(std::nullopt).max, 25'000'000);
  auto limited = LimitBitrate(DisplayBitrate(Link::Direct), 5'000'000.0);
  EXPECT_EQ(limited.initial, 5'000'000);
  EXPECT_EQ(limited.max, 5'000'000);
  EXPECT_EQ(limited.min, 1'000'000);
  EXPECT_EQ(RelayedCeiling(Link::Relay, std::nullopt, 8.0), 8'000'000);
  EXPECT_EQ(RelayedCeiling(Link::Relay, 4'000'000.0, 8.0), 4'000'000);
  EXPECT_EQ(RelayedCeiling(Link::Direct, std::nullopt, 8.0), std::nullopt);
  EXPECT_EQ(PacingFor(Link::Lan, 0), 250'000'000);
  EXPECT_EQ(PacingFor(Link::Direct, 100'000'000), 240'000'000);
}

TEST(DisplaySize, FitsLikeTheElectronPublisher) {
  EXPECT_EQ(FitDisplaySize(5760, 3240, std::nullopt, std::nullopt), (Size{3840, 2160}));
  EXPECT_EQ(FitDisplaySize(5760, 3240, Size{2560, 1600}, std::nullopt), (Size{2560, 1440}));
  EXPECT_EQ(FitDisplaySize(5760, 3240, Size{1179, 2556}, std::nullopt), (Size{1178, 662}));
  EXPECT_EQ(FitDisplaySize(1920, 1080, Size{3840, 2160}, std::nullopt), (Size{1920, 1080}));
  EXPECT_EQ(FitDisplaySize(5760, 3240, std::nullopt, 1080), (Size{1920, 1080}));
  EXPECT_EQ(FitDisplaySize(1200, 3000, std::nullopt, 720), (Size{720, 1800}));
  EXPECT_EQ(FitDisplaySize(1920, 1080, std::nullopt, 1440), (Size{1920, 1080}));
  Size laptop{1512, 982};
  EXPECT_EQ(FitDisplaySize(5760, 3240, CaptureViewport(Link::Lan, laptop, std::nullopt), std::nullopt), (Size{3840, 2160}));
  EXPECT_EQ(FitDisplaySize(5760, 3240, CaptureViewport(Link::Direct, laptop, std::nullopt), std::nullopt), (Size{1512, 850}));
  EXPECT_EQ(CaptureViewport(Link::Direct, laptop, 2), std::nullopt);
  EXPECT_EQ(CaptureViewport(Link::Lan, laptop, 1), laptop);
  auto at1x = AtDensity({2560, 1440, 3840, 2160}, 1);
  EXPECT_EQ(at1x.pixelWidth, 2560);
  EXPECT_EQ(at1x.pixelHeight, 1440);
}

TEST(Quality, ReopensForSizeAndRetunesForBitrate) {
  Quality none;
  EXPECT_EQ(DisplayQualityChange(none, none), QualityChange::None);
  EXPECT_EQ(DisplayQualityChange(none, Quality{5'000'000.0, std::nullopt, std::nullopt}), QualityChange::Retune);
  EXPECT_EQ(DisplayQualityChange(none, Quality{std::nullopt, 1080, std::nullopt}), QualityChange::Reopen);
  EXPECT_EQ(DisplayQualityChange(none, Quality{std::nullopt, std::nullopt, 1}), QualityChange::Reopen);
}

TEST(Link, ClassifiesTheSelectedPair) {
  auto line = [](const char *address, const char *type) {
    return std::string("a=candidate:1 1 UDP 2122317823 ") + address + " 50000 typ " + type;
  };
  EXPECT_EQ(ClassifyLink(line("10.0.0.12", "host"), line("10.0.0.89", "host")), Link::Lan);
  EXPECT_EQ(ClassifyLink(line("192.168.1.4", "host"), line("172.20.3.9", "prflx")), Link::Lan);
  EXPECT_EQ(ClassifyLink(line("fe80::1", "host"), line("fd12::7", "host")), Link::Lan);
  EXPECT_EQ(ClassifyLink(line("100.64.1.2", "host"), line("100.70.3.4", "host")), Link::Direct);
  EXPECT_EQ(ClassifyLink(line("203.0.113.7", "srflx"), line("10.0.0.2", "host")), Link::Direct);
  EXPECT_EQ(ClassifyLink(line("10.0.0.2", "relay"), line("10.0.0.3", "host")), Link::Relay);
  EXPECT_EQ(ClassifyLink(line("172.32.0.1", "host"), line("10.0.0.3", "host")), Link::Direct);
  EXPECT_EQ(ClassifyLink("garbage", line("10.0.0.3", "host")), std::nullopt);
}
