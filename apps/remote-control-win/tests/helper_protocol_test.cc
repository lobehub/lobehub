#include <gtest/gtest.h>

#include <filesystem>
#include <fstream>
#include <nlohmann/json.hpp>
#include <sstream>

#include "helper/HelperProtocol.h"

namespace fs = std::filesystem;
using nlohmann::json;

namespace {

// Shared with apps/stream-mac (FixtureTests.swift) and the app (protocol.test.ts).
std::vector<std::pair<std::string, std::string>> Fixtures(const char *dir) {
  std::vector<std::pair<std::string, std::string>> out;
  for (const auto &entry : fs::directory_iterator(fs::path(HELPER_FIXTURES) / dir)) {
    std::ifstream in(entry.path(), std::ios::binary);
    std::stringstream text;
    text << in.rdbuf();
    out.emplace_back(entry.path().filename().string(), text.str());
  }
  return out;
}

}  // namespace

TEST(HelperProtocol, AppMessagesDecodeAndRoundTrip) {
  auto all = Fixtures("app-to-helper");
  ASSERT_GE(all.size(), 9u);
  for (const auto &[name, text] : all) {
    auto message = lobe::helper::DecodeAppToHelper(text);
    ASSERT_TRUE(message.has_value()) << name;
    EXPECT_EQ(json::parse(lobe::helper::Encode(*message)), json::parse(text)) << name;
  }
}

TEST(HelperProtocol, HelperMessagesEncodeExactlyAsTheAppExpects) {
  auto all = Fixtures("helper-to-app");
  ASSERT_GE(all.size(), 5u);
  for (const auto &[name, text] : all) {
    auto message = lobe::helper::DecodeHelperToApp(text);
    ASSERT_TRUE(message.has_value()) << name;
    EXPECT_EQ(json::parse(lobe::helper::Encode(*message)), json::parse(text)) << name;
  }
}

TEST(HelperProtocol, RefusesAGuestWithAnAccessItDoesNotKnow) {
  EXPECT_FALSE(lobe::helper::DecodeHelperToApp(
      R"({"type":"publishing","sessions":[{"guest":"admin","id":"s1","startedAt":1,"viewerName":"Mia"}]})"));
}

// The Windows publisher's own messages, which a Mac helper never sees.
TEST(HelperProtocol, WindowsMessagesRoundTrip) {
  for (const auto &[name, text] : Fixtures("../helper-protocol-win/app-to-helper")) {
    auto message = lobe::helper::DecodeAppToHelper(text);
    ASSERT_TRUE(message.has_value()) << name;
    EXPECT_EQ(json::parse(lobe::helper::Encode(*message)), json::parse(text)) << name;
  }
  for (const auto &[name, text] : Fixtures("../helper-protocol-win/helper-to-app")) {
    auto message = lobe::helper::DecodeHelperToApp(text);
    ASSERT_TRUE(message.has_value()) << name;
    EXPECT_EQ(json::parse(lobe::helper::Encode(*message)), json::parse(text)) << name;
  }
  EXPECT_FALSE(lobe::helper::DecodeAppToHelper(R"({"type":"challenge","nonce":"abc"})"));
  EXPECT_FALSE(lobe::helper::DecodeAppToHelper(R"({"type":"challenge","nonce":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"})"));
}

TEST(HelperProtocol, IgnoresWhatItDoesNotUnderstand) {
  using lobe::helper::DecodeAppToHelper;
  EXPECT_FALSE(DecodeAppToHelper(R"({"type":"tool_call_request"})"));
  EXPECT_FALSE(DecodeAppToHelper(R"({"type":"consent-result","granted":"yes","requestId":1})"));
  EXPECT_FALSE(DecodeAppToHelper(R"({"type":"consent-result","granted":true,"requestId":1.5})"));
  EXPECT_FALSE(DecodeAppToHelper(R"({"type":"gateway","config":{"deviceId":"","gatewayUrl":"g","serverUrl":"s","token":"t","userId":"u"}})"));
  EXPECT_FALSE(DecodeAppToHelper("not json"));
  EXPECT_FALSE(DecodeAppToHelper("[1,2]"));
}

TEST(HelperProtocol, EncodesWholeMillisecondsAsIntegers) {
  lobe::helper::PublishingSession session{"s1", lobe::helper::SessionSource{"display", std::nullopt}, 1735300000000.0, "Mac", std::nullopt};
  std::string line = lobe::helper::Encode(lobe::helper::HelperToApp{lobe::helper::out::Publishing{{session}}});
  EXPECT_NE(line.find("\"startedAt\":1735300000000"), std::string::npos) << line;
  EXPECT_EQ(line.find("1735300000000.0"), std::string::npos) << line;
  EXPECT_EQ(line.find('\n'), std::string::npos);
}
