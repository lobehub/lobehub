#include <gtest/gtest.h>

#include <fstream>
#include <regex>
#include <sstream>
#include <string>

#include "input/ScanCodes.h"

// The table follows apps/desktop/src/main/modules/streaming/input/windowsScanCodes.ts, read here
// from its source so the two cannot drift apart.
TEST(ScanCodes, MatchTheElectronPublishersTable) {
  std::ifstream in(WINDOWS_SCAN_CODES_TS);
  ASSERT_TRUE(in) << WINDOWS_SCAN_CODES_TS;
  std::stringstream text;
  text << in.rdbuf();
  std::string source = text.str();
  std::regex entry(R"(\n  (\w+): 0x([0-9a-f]+),)");
  int named = 0;
  for (std::sregex_iterator it(source.begin(), source.end(), entry), end; it != end; ++it) {
    std::string code = (*it)[1];
    uint32_t expected = static_cast<uint32_t>(std::stoul((*it)[2], nullptr, 16));
    EXPECT_EQ(lobe::input::ScanCodeForCode(code), expected) << code;
    named++;
  }
  EXPECT_GT(named, 50);
}

TEST(ScanCodes, CoverLettersDigitsAndFunctionKeys) {
  using lobe::input::ScanCodeForCode;
  EXPECT_EQ(ScanCodeForCode("KeyQ"), 0x10u);
  EXPECT_EQ(ScanCodeForCode("KeyA"), 0x1eu);
  EXPECT_EQ(ScanCodeForCode("KeyM"), 0x32u);
  EXPECT_EQ(ScanCodeForCode("Digit1"), 0x02u);
  EXPECT_EQ(ScanCodeForCode("Digit0"), 0x0bu);
  EXPECT_EQ(ScanCodeForCode("F1"), 0x3bu);
  EXPECT_EQ(ScanCodeForCode("F10"), 0x44u);
  EXPECT_EQ(ScanCodeForCode("F11"), 0x57u);
  EXPECT_FALSE(ScanCodeForCode("F13"));
  EXPECT_FALSE(ScanCodeForCode("Fn"));
  EXPECT_FALSE(ScanCodeForCode("Keya"));
  EXPECT_FALSE(ScanCodeForCode("toString"));
}
