#include <gtest/gtest.h>

#include "H264.h"

namespace {

std::vector<uint8_t> Bytes(std::initializer_list<int> values) {
  std::vector<uint8_t> out;
  for (int value : values) out.push_back(static_cast<uint8_t>(value));
  return out;
}

}  // namespace

// What the Media Foundation encoders hand over for a keyframe: AUD, SPS, PPS and an IDR slice.
TEST(H264, SplitsAKeyframeIntoParameterSetsAndAvcc) {
  auto annexB = Bytes({0, 0, 0, 1, 0x09, 0xf0,                 // AUD
                       0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f,     // SPS
                       0, 0, 1, 0x68, 0xce, 0x3c, 0x80,        // PPS, 3-byte start code
                       0, 0, 0, 1, 0x65, 0x88, 0x84, 0x00});   // IDR with a trailing zero
  auto unit = lobe::AnnexBToAvcc(annexB.data(), annexB.size());
  EXPECT_TRUE(unit.key);
  ASSERT_EQ(unit.paramSets.size(), 2u);
  EXPECT_EQ(unit.paramSets[0], Bytes({0x67, 0x42, 0x00, 0x1f}));
  EXPECT_EQ(unit.paramSets[1], Bytes({0x68, 0xce, 0x3c, 0x80}));
  EXPECT_EQ(unit.data, Bytes({0, 0, 0, 3, 0x65, 0x88, 0x84}));
}

TEST(H264, KeepsADeltaFrameWithoutParameterSets) {
  auto annexB = Bytes({0, 0, 0, 1, 0x41, 0x9a, 0x02});
  auto unit = lobe::AnnexBToAvcc(annexB.data(), annexB.size());
  EXPECT_FALSE(unit.key);
  EXPECT_TRUE(unit.paramSets.empty());
  EXPECT_EQ(unit.data, Bytes({0, 0, 0, 3, 0x41, 0x9a, 0x02}));
}
